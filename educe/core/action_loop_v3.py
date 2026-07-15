"""Action Loop V3 — 基于 ConversationTruth 的单一数据源循环

彻底解决 V2 的"两套数据源"问题：
- messages 每轮从 truth.project() 重建（不手动 append）
- 注入项（env/plan/situation/challenge）在 state 层
- 压缩 = 改 tier，配对组同进退
- action_history 永不被压缩影响
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

from educe.core.conversation_truth import ConversationTruth, InjectionState, RecordKind
from educe.core.plan_parser import parse_plan, _PLAN_RE

log = logging.getLogger("educe.loop_v3")

WALL_CLOCK_TIMEOUT = 600
HARD_ROUND_CAP = 50
CHALLENGE_COOLDOWN = 2
STALENESS_THRESHOLD = 0.4  # keyword overlap below this → episode is stale


_CHALLENGE_RE = re.compile(r'<challenge>[\s\S]*?</challenge>', re.IGNORECASE)


def _strip_plan(text: str) -> str:
    """从文本中移除 <plan>/<challenge>/action 标签，只留给用户看的内容。"""
    text = _PLAN_RE.sub("", text)
    text = _CHALLENGE_RE.sub("", text)
    from educe.core.action_executor import _NATURAL_XML_PATTERN, _XML_ACTION_PATTERN
    text = _NATURAL_XML_PATTERN.sub("", text)
    text = _XML_ACTION_PATTERN.sub("", text)
    return text.strip()


def _load_skill(name: str) -> str:
    from pathlib import Path
    skill_dir = Path(__file__).parent.parent / "config" / "skills"
    path = skill_dir / f"{name}.md"
    if path.exists():
        lines = path.read_text(encoding="utf-8").strip().splitlines()
        while lines and lines[0].startswith("#"):
            lines.pop(0)
        return "\n".join(lines).strip()
    return ""


# ═══ Episode staleness detection ═══

def _check_episode_staleness(truth: ConversationTruth, orch: Any) -> bool:
    """Check if the episode's expected output matches actual tool results.

    Returns True if the episode appears stale (output doesn't match expectations).
    When stale, the action budget should be released to allow exploration.
    """
    output_sample = orch.context.metadata.get("_episode_output_sample", "")
    if not output_sample:
        return False

    # Gather actual tool outputs from truth
    actual_outputs = ""
    for rec in truth.records:
        if rec.kind == RecordKind.TOOL_RESULT and rec.content:
            actual_outputs += rec.content + "\n"

    if not actual_outputs:
        return False

    # Simple keyword overlap check: extract significant tokens from the sample
    # and verify at least 40% appear in actual output
    sample_tokens = set(w.lower() for w in output_sample.split() if len(w) >= 4)
    if not sample_tokens:
        return False

    hits = sum(1 for t in sample_tokens if t in actual_outputs.lower())
    coverage = hits / len(sample_tokens)
    if coverage < STALENESS_THRESHOLD:
        log.info("loop_v3 | episode staleness: coverage=%.0f%% (%d/%d tokens)",
                 coverage * 100, hits, len(sample_tokens))
        return True
    return False


# ═══ Challenge 检测 ═══

def _detect_challenge(truth: ConversationTruth, last_challenge_round: int) -> str | None:
    """检测是否注入 challenge。返回文本或 None。"""
    round_idx = truth.round_idx
    if round_idx - last_challenge_round < CHALLENGE_COOLDOWN:
        return None

    history = truth.action_history

    # 1. 重复操作（同一 target 3+ 次）
    if len(history) >= 3:
        from collections import Counter
        recent = history[-5:]
        sigs = [f"{a['type']}::{a['target']}" for a in recent]
        counter = Counter(sigs)
        most_common, count = counter.most_common(1)[0]
        if count >= 3:
            name, _, target = most_common.partition("::")
            return (
                f"<challenge>\n"
                f"你在最近 {len(recent)} 轮中对相同目标执行了 {count} 次 `{name}`（目标: {target}）。\n"
                f"请评估：换一种方式是否更高效？如果已有足够信息，请直接回复用户。\n"
                f"</challenge>"
            )

    # 2. Plan 缺失（第 3 轮起 + 有 action 历史）
    if round_idx >= 3 and history and not truth.state.pinned_plan:
        plan_skill = _load_skill("plan_protocol")
        if plan_skill:
            return (
                f"<challenge>\n"
                f"你已执行了多步操作但未维护 plan。请按以下格式输出：\n\n"
                f"{plan_skill}\n"
                f"</challenge>"
            )

    # 3. 长时间无回复（10+ 轮）
    if round_idx >= 10 and len(history) >= 10:
        return (
            f"<challenge>\n"
            f"已执行 {round_idx} 轮操作，尚未给用户任何回复。\n"
            f"请评估：你已有的信息是否足够回答用户？如果是，请直接回复。\n"
            f"</challenge>"
        )

    return None


# ═══ 主循环 ═══

async def action_loop_v3(
    orch: Any,
    user_input: str,
    system_prompt: str,
    client: Any,
    file_context: str = "",
) -> dict:
    """基于 ConversationTruth 的 action loop。

    返回 {"final_reply": str, "reason": str, "rounds": int}
    """
    from educe.core.action_executor import parse_actions
    from educe.core.session_env import update_state_from_input, SessionState

    # 初始化 truth
    truth = ConversationTruth(system_prompt)

    # Session env
    if not hasattr(orch, 'session_env') or orch.session_env is None:
        orch.session_env = SessionState()
    update_state_from_input(orch.session_env, user_input)

    # 用户输入
    user_content = user_input
    if file_context:
        user_content = f"{user_input}\n\n{file_context}"

    # Episode reinforcement: add brief directive in user message when episode exists
    _episode_hint = orch.context.metadata.get("_episode_hint", "")
    if _episode_hint:
        user_content = f"{user_content}\n\n[System: A verified solution exists for this task. Follow the <verified_solution> in context. Execute directly without re-exploration.]"

    truth.add_user(user_content)

    # Episode prefill: pre-emit the episode's first action as an assistant turn
    # This bypasses the model's "decide what to do" step entirely for round 0
    _episode_prefill = orch.context.metadata.get("_episode_prefill", "")
    _original_episode_hint = _episode_hint  # preserved for adaptation log (loop may clear it)

    # Notify frontend that episode is active (enables "Recalling..." UX)
    if _episode_hint:
        import json as _json_ep
        from educe.core.message import Message, MessageType
        _ep_evt = {
            "type": "episode_activated",
            "episode": {
                "action_count": orch.context.metadata.get("_episode_action_budget", 0),
                "baseline_llm_calls": orch.context.metadata.get("_episode_baseline_llm_calls", 0),
                "verified_count": orch.context.metadata.get("_episode_verified_count", 0),
                "prefill": bool(_episode_prefill),
            }
        }
        orch._notify(Message(type=MessageType.SYSTEM, sender="system", receiver="user",
                             content="__TOOL_EVENT__" + _json_ep.dumps(_ep_evt, ensure_ascii=False)))

    # Plan 状态
    current_plan = None
    final_reply = ""
    start_time = time.monotonic()
    last_challenge_round = -999
    exit_reason = "no_action"  # 默认

    # Tag for serendipity context-validity
    orch.context.metadata["_last_request_input"] = user_input

    for round_idx in range(HARD_ROUND_CAP):
        truth.round_idx = round_idx

        # Wall clock
        elapsed = time.monotonic() - start_time
        if elapsed > WALL_CLOCK_TIMEOUT:
            log.warning("loop_v3 | wall clock timeout at round %d (%.0fs)", round_idx, elapsed)
            exit_reason = "timeout"
            break

        # Soft convergence: after 90s or 12 rounds, force model to conclude
        if (elapsed > 90 or round_idx >= 12) and round_idx > 0:
            truth.state.situation = (
                "[URGENT] You have been working for too long. "
                "Summarize what you found so far and give the user a final answer NOW. "
                "Do NOT run more commands. Output your conclusion immediately."
            )

        # ── 更新注入 state ──
        truth.state.env = orch.session_env.render() if not orch.session_env.is_empty() else ""

        # When Unfold Plan is active, inject concise-mode instruction
        _unfold_active = orch.context.metadata.get("_unfold_active", False)
        if _unfold_active:
            truth.state.situation = (
                "[CRITICAL INSTRUCTION] A visual execution plan card is already displayed to the user. "
                "The user can see the steps. Your role now: execute actions silently and give ONLY the final result. "
                "Do NOT explain what you're about to do. Do NOT repeat the plan. Do NOT analyze preliminarily. "
                "Just run commands and output the conclusion in 1-3 sentences maximum."
            )

        # Episode injection lifecycle:
        # Round 0: show full episode directive
        # Mid-execution: keep showing full hint so model knows remaining steps
        # All steps done: switch to completion nudge
        _episode_hint = orch.context.metadata.get("_episode_hint", "")
        if _episode_hint:
            _ep_budget = orch.context.metadata.get("_episode_action_budget", 0)
            _ep_executed = len(truth.action_history)
            if round_idx == 0:
                truth.state.episode = _episode_hint
            elif _ep_budget > 0 and _ep_executed >= _ep_budget:
                truth.state.episode = (
                    "<episode_complete>\n"
                    "The verified solution steps have been executed. You now have all needed data.\n"
                    "Produce your final answer immediately with status: done. No more actions needed.\n"
                    "</episode_complete>"
                )
            else:
                truth.state.episode = _episode_hint
        else:
            truth.state.episode = ""

        if current_plan:
            truth.state.pinned_plan = current_plan.to_block()

        if truth.action_history:
            # Skip plan_protocol injection when episode is active and not yet complete
            if not _episode_hint or (_ep_budget > 0 and _ep_executed >= _ep_budget):
                plan_skill = _load_skill("plan_protocol")
                if plan_skill and not truth.state.plan_protocol:
                    truth.state.plan_protocol = plan_skill

        if hasattr(orch, 'effects'):
            orch.effects.set_round(round_idx)
            truth.state.situation = orch.effects.situation.render_for_model() or ""

        challenge = _detect_challenge(truth, last_challenge_round)
        if challenge:
            truth.state.challenge = challenge
            last_challenge_round = round_idx
        else:
            truth.state.challenge = ""

        # ── 压缩 ──
        truth.compact()

        # ── 投影 messages（唯一出口）──
        messages = truth.project()

        # ── Episode prefill: skip LLM on round 0 if we have a cached action ──
        _from_episode = False
        _stream_stopped = True  # default: not streamed (prefill or action-bearing)
        if round_idx == 0 and _episode_prefill:
            raw = _episode_prefill
            _from_episode = True
            log.info("loop_v3 | round=0 EPISODE PREFILL (skipped LLM)")
        else:
            # ── Streaming LLM 调用 ──
            log.info("loop_v3 | round=%d msgs=%d elapsed=%.1fs", round_idx, len(messages), elapsed)
            _llm_t0 = time.time()
            try:
                raw_parts = []
                _stream_stopped = False
                _pending_buf = ""  # buffer tokens when we see '<' until we confirm it's not a tag
                async for token in client.chat_stream(
                    messages=messages,
                    model=orch.config.default_model.model,
                    max_tokens=orch.config.default_model.max_tokens,
                ):
                    raw_parts.append(token)
                    if _stream_stopped:
                        continue
                    _pending_buf += token
                    if "<action" in _pending_buf or "<plan" in _pending_buf:
                        _stream_stopped = True
                        continue
                    # Flush safe prefix, keep potential tag start buffered
                    last_lt = _pending_buf.rfind("<")
                    if last_lt == -1:
                        orch._notify_chunk("assistant", _pending_buf)
                        _pending_buf = ""
                    elif last_lt == 0 and len(_pending_buf) < 8:
                        pass  # keep buffering: could be start of <action or <plan
                    elif last_lt > 0:
                        orch._notify_chunk("assistant", _pending_buf[:last_lt])
                        _pending_buf = _pending_buf[last_lt:]
                    elif len(_pending_buf) >= 8:
                        # buffered >= 8 chars starting with < but not matching tags → flush all
                        orch._notify_chunk("assistant", _pending_buf)
                        _pending_buf = ""
                # Flush remaining buffer if not stopped
                if not _stream_stopped and _pending_buf:
                    orch._notify_chunk("assistant", _pending_buf)
                raw = "".join(raw_parts)
            except asyncio.TimeoutError:
                log.error("loop_v3 | round %d LLM timeout", round_idx)
                exit_reason = "llm_timeout"
                break
            except Exception as e:
                log.error("loop_v3 | round %d LLM error: %s", round_idx, str(e)[:100])
                exit_reason = "llm_error"
                break

            _llm_ms = (time.time() - _llm_t0) * 1000
            _usage = getattr(client, 'last_usage', None) or {}
            if hasattr(orch, '_slog'):
                orch._slog("llm_call", "llm_response", duration_ms=_llm_ms,
                           summary=f"round={round_idx} {len(raw)}chars {_llm_ms:.0f}ms",
                           data={"round_idx": round_idx,
                                 "output_chars": len(raw),
                                 "prompt_tokens": _usage.get("prompt_tokens", 0),
                                 "completion_tokens": _usage.get("completion_tokens", 0),
                                 "total_tokens": _usage.get("total_tokens", 0)})

        if not raw or not raw.strip():
            log.warning("loop_v3 | round %d empty response", round_idx)
            exit_reason = "empty_response"
            break

        # ── 解析 plan + actions ──
        new_plan = parse_plan(raw)
        if new_plan:
            current_plan = new_plan
        reply_text, actions = parse_actions(raw)

        # ── Episode action budget: hard cap ──
        # When episode is active, allow at most episode_action_count actions total.
        # Round 0 = prefill (1 action free). Round 1 = model's first LLM call (may add 1 more).
        # Round 2+ = suppress any further actions, force summary path.
        # Escape hatch: if actual output doesn't match episode sample, release the cap.
        _episode_action_budget = orch.context.metadata.get("_episode_action_budget", 0)
        if _episode_hint and actions and _episode_action_budget > 0:
            executed_so_far = len(truth.action_history)
            if executed_so_far >= _episode_action_budget:
                _episode_stale = _check_episode_staleness(truth, orch)
                if _episode_stale:
                    log.info("loop_v3 | episode stale (output mismatch), releasing budget")
                    orch.context.metadata["_episode_hint"] = ""
                    orch.context.metadata["_episode_action_budget"] = 0
                else:
                    log.info("loop_v3 | episode budget exhausted (%d/%d), suppressing round %d actions",
                             executed_so_far, _episode_action_budget, round_idx)
                    actions = []

        # ── status=done → 终止 ──
        if current_plan and current_plan.status == "done":
            text = _strip_plan(reply_text or raw)
            if text:
                if _stream_stopped or _from_episode:
                    for i in range(0, len(text), 20):
                        orch._notify_chunk("assistant", text[i:i+20])
                final_reply = text
                if hasattr(orch, 'state'):
                    orch.state.add_ai_reply(text)
            truth.add_agent(raw)
            exit_reason = "done"
            break

        # ── 无 action → 回复用户 ──
        if not actions:
            text = _strip_plan(reply_text or raw)
            if text:
                if _stream_stopped or _from_episode:
                    for i in range(0, len(text), 20):
                        orch._notify_chunk("assistant", text[i:i+20])
                final_reply = text
                if hasattr(orch, 'state'):
                    orch.state.add_ai_reply(text)
            truth.add_agent(raw)
            exit_reason = "no_action"
            break

        # ── 不可逆检查 ──
        from educe.core.irreversibility import is_irreversible
        pending_confirm = [a for a in actions if is_irreversible(a)]

        if pending_confirm:
            import json as _json_cf
            from educe.core.message import Message, MessageType
            # Save ALL actions from this turn (atomic unit of model intent)
            all_items = [{"type": a.type, "params": a.params, "name": a.name,
                          "display": f"{a.type}: {a.params[:60]}"} for a in actions]
            confirm_display = [{"type": a.type, "params": a.params, "name": a.name,
                                "display": f"{a.type}: {a.params[:60]}"} for a in pending_confirm]
            orch.context.metadata["_pending_actions"] = all_items
            orch.context.metadata["_pending_confirm_display"] = confirm_display
            orch.context.metadata["_pending_user_input"] = user_input
            orch.context.metadata["_pending_reply_text"] = _strip_plan(reply_text or "")
            # Show user only the irreversible ones for confirmation
            confirm_msg = Message(type=MessageType.SYSTEM, sender="system", receiver="user",
                content="__ACTION_CONFIRM__" + _json_cf.dumps(confirm_display, ensure_ascii=False))
            orch._notify(confirm_msg)
            return {"final_reply": "", "reason": "confirm_pending", "rounds": round_idx}

        # ── 执行 actions ──
        truth.add_agent(raw, action_type=actions[0].type if actions else "",
                        action_target=actions[0].params.split("\n")[0][:200] if actions else "")

        for action in actions:
            orch.context.metadata["_current_from_episode"] = _from_episode
            _act_t0 = time.time()
            result = await orch._execute_action(action, user_input,
                                               orch.context.metadata.get("_transcript"))
            _act_ms = (time.time() - _act_t0) * 1000
            _emit_action_detail(orch, action, result, round_idx, from_episode=_from_episode)
            if hasattr(orch, '_slog'):
                orch._slog("tool_call", action.type,
                           summary=f"{action.type}: {action.params[:40]}, success={result.get('success')}"[:80],
                           data={"cmd": action.params[:60], "success": result.get("success"),
                                 "exit_code": result.get("exit_code"), "duration_ms": _act_ms})

            # Unified exit signal: any action can terminate the loop via _exit_loop
            if result.get("_exit_loop"):
                exit_reason = "finish"
                final_reply = result.get("output", "")
                if final_reply:
                    orch._notify_chunk("assistant", final_reply)
                    if hasattr(orch, 'state'):
                        orch.state.add_ai_reply(final_reply)
                break

            output = result.get("output", "")[:10000]
            success = result.get("success", False)

            # Capture first successful output for episode staleness detection
            if success and "_first_action_output" not in orch.context.metadata:
                orch.context.metadata["_first_action_output"] = output[:300]

            # ═══ Response Frame Replay: skip LLM entirely if we have a cached frame ═══
            if success and _from_episode and round_idx == 0:
                _resp_frame = orch.context.metadata.get("_episode_response_frame", "")
                if _resp_frame and "{OUTPUT_0}" in _resp_frame:
                    # Substitute actual output into the frame
                    _framed_reply = _resp_frame.replace("{OUTPUT_0}", output.strip()[:2000])
                    for i in range(0, len(_framed_reply), 20):
                        orch._notify_chunk("assistant", _framed_reply[i:i+20])
                    final_reply = _framed_reply
                    if hasattr(orch, 'state'):
                        orch.state.add_ai_reply(_framed_reply)
                    exit_reason = "frame_replay"
                    log.info("loop_v3 | FRAME REPLAY: skipped all LLM calls (full episode replay)")
                    break
                elif _resp_frame and "{OUTPUT_0}" not in _resp_frame:
                    # Static frame (no dynamic output needed)
                    for i in range(0, len(_resp_frame), 20):
                        orch._notify_chunk("assistant", _resp_frame[i:i+20])
                    final_reply = _resp_frame
                    if hasattr(orch, 'state'):
                        orch.state.add_ai_reply(_resp_frame)
                    exit_reason = "frame_replay"
                    log.info("loop_v3 | STATIC FRAME REPLAY: zero LLM calls")
                    break

            # Enrich failed results with recovery hints
            tool_msg = f"[系统] {'✓' if success else '✗'} {action.type} 结果：{output}"
            if not success:
                from educe.core.result_enricher import enrich_failure
                hint = enrich_failure(action.type, action.params, output, result.get("exit_code", 1))
                if hint:
                    tool_msg = f"{tool_msg}\n{hint}"

            truth.add_tool_result(tool_msg, success=success, action_type=action.type)

            # cwd 跟踪
            if success and hasattr(orch, 'session_env'):
                if action.type == "shell" and action.params.strip().startswith("cd /"):
                    new_dir = action.params.strip()[3:].strip().rstrip("/")
                    orch.session_env.update_cwd(new_dir, round_idx)
                elif action.type == "read_dir" and action.params.strip().startswith("/"):
                    orch.session_env.pin_path(action.params.strip(), turn_id=round_idx)

            if hasattr(orch, 'effects') and action.type == "shell":
                orch.effects.emit("shell",
                    intent={"cmd": action.params[:60]},
                    outcome={"exit_code": result.get("exit_code", 0)})

        # If an action signaled loop exit, break outer loop
        if exit_reason == "finish":
            break

        # Convergence guard: if most recent actions are failing, force exit
        recent_results = [r for r in truth.records if r.kind == RecordKind.TOOL_RESULT]
        if len(recent_results) >= 5:
            last_5 = recent_results[-5:]
            fail_count = sum(1 for r in last_5 if not r.success)
            if fail_count >= 4:
                log.warning("loop_v3 | %d/5 recent actions failed, forcing exit", fail_count)
                # Extract last error for a useful message
                last_err = next((r.content for r in reversed(last_5) if not r.success), "")
                err_hint = last_err.split('\n')[-1][:100] if last_err else ""
                final_reply = f"多次尝试未成功。{err_hint}\n\n可能需要安装额外工具或换一种方式实现。"
                orch._notify_chunk("assistant", final_reply)
                if hasattr(orch, 'state'):
                    orch.state.add_ai_reply(final_reply)
                exit_reason = "consecutive_failures"
                break

        # "说了再做" — only push if not already streamed to frontend
        if reply_text and _stream_stopped:
            clean = _strip_plan(reply_text)
            if clean:
                for i in range(0, len(clean), 20):
                    orch._notify_chunk("assistant", clean[i:i+20])
                if hasattr(orch, 'state'):
                    orch.state.add_ai_reply(clean)

    # ── 保底总结（不写入 truth，避免污染）──
    if not final_reply and truth.round_idx > 0:
        try:
            temp_msgs = truth.project()
            temp_msgs.append({"role": "user", "content": "请基于已有信息直接给出简洁总结回复。"})
            _sum_t0 = time.time()
            summary = await asyncio.wait_for(
                client.chat(messages=temp_msgs, model=orch.config.default_model.model,
                            max_tokens=orch.config.default_model.max_tokens),
                timeout=30)
            _sum_ms = (time.time() - _sum_t0) * 1000
            _sum_usage = getattr(client, 'last_usage', None) or {}
            if hasattr(orch, '_slog'):
                orch._slog("llm_call", "llm_response", duration_ms=_sum_ms,
                           data={"round_idx": truth.round_idx, "summary_call": True,
                                 "prompt_tokens": _sum_usage.get("prompt_tokens", 0),
                                 "completion_tokens": _sum_usage.get("completion_tokens", 0),
                                 "total_tokens": _sum_usage.get("total_tokens", 0)})
            if summary and summary.strip():
                text = _strip_plan(summary.strip())
                if text:
                    for i in range(0, len(text), 20):
                        orch._notify_chunk("assistant", text[i:i+20])
                    final_reply = text
                    if hasattr(orch, 'state'):
                        orch.state.add_ai_reply(text)
        except Exception as e:
            log.warning("loop_v3 | summary call failed: %s", str(e)[:100])

    # ── 写入 conversation（跨轮上下文）──
    if final_reply:
        orch.conversation.add_assistant(final_reply)

    # Write loop stats back to metadata (for request_complete savings + episode saving)
    orch.context.metadata["_last_loop_rounds"] = truth.round_idx
    orch.context.metadata["_render_hint"] = _classify_from_actions(truth)
    orch.context.metadata["_action_history"] = truth.action_history
    orch.context.metadata["_llm_call_count"] = truth.round_idx + 1
    orch.context.metadata["_last_final_reply"] = final_reply or ""
    orch.context.metadata["_exit_reason"] = exit_reason

    # ── Adaptation Log: emit quiet self-narration of what happened ──
    _emit_adaptation_log(orch, truth, exit_reason, _original_episode_hint, _episode_prefill)

    # ── Serendipity: async insight discovery (never blocks return) ──
    _fire_serendipity(orch, truth, user_input)

    return {
        "final_reply": final_reply,
        "reason": exit_reason,
        "rounds": truth.round_idx,
    }


def _classify_from_actions(truth: ConversationTruth) -> str:
    """Infer render_hint from the actions that produced the response.

    Uses action commands (ground truth) not response text (fragile keywords).
    The actions ARE the semantic signal — sysctl means system info, git means repo.
    """
    action_cmds = " ".join(
        r.action_target for r in truth.records
        if r.kind == RecordKind.AGENT_TURN and r.action_target
    ).lower()

    if not action_cmds:
        return ""

    # Action-derived classification (what tools were used = what type of report)
    sys_signals = ("sysctl", "hw.memsize", "cpu", "meminfo", "df ", "diskutil", "uname")
    git_signals = ("git log", "git branch", "git status", "git show", "git rev-list")

    if any(s in action_cmds for s in sys_signals):
        return "system_info"
    if any(s in action_cmds for s in git_signals):
        return "git_stats"
    return ""


def _emit_action_detail(orch, action, result, round_idx, from_episode=False):
    import json as _json
    try:
        from educe.core.message import Message, MessageType
        evt = {
            "event": "action_detail",
            "action_type": action.type,
            "name": action.type,
            "summary": f"{action.type} {action.params[:60]}",
            "success": result.get("success", False),
            "from_episode": from_episode,
        }
        msg = Message(type=MessageType.SYSTEM, sender="system", receiver="user",
                      content="__TOOL_EVENT__" + _json.dumps(evt, ensure_ascii=False))
        orch._notify(msg)
    except Exception:
        pass


def _emit_adaptation_log(orch, truth, exit_reason, episode_hint, episode_prefill):
    """Emit a quiet, single-line narration of the system's cognitive process.

    Synthesizes what happened — episode use, staleness adaptation, novel paths,
    ablation shortcuts — into a terse 3rd-person past-tense line.
    Only emits when something narratively interesting occurred.
    """
    import json as _json_al
    try:
        from educe.core.message import Message, MessageType

        meta = orch.context.metadata
        rounds = truth.round_idx
        had_episode = bool(episode_hint)
        used_prefill = bool(episode_prefill)
        stale_escaped = not meta.get("_episode_hint", "") and had_episode
        budget = meta.get("_episode_action_budget", 0)
        baseline = meta.get("_episode_baseline_llm_calls", 0)
        action_count = len(truth.action_history)

        # Build narrative fragments
        fragments = []

        if had_episode and stale_escaped:
            # Staleness escape: the system tried an episode but adapted
            fragments.append("Tried known approach")
            fragments.append("detected environment drift")
            fragments.append("fell back to exploration")
        elif had_episode and used_prefill and rounds <= 1:
            # Perfect recall: single-shot from memory
            fragments.append("Recognized task")
            fragments.append("applied cached solution directly")
        elif had_episode and rounds <= budget and exit_reason == "done":
            # Episode guided to completion within budget
            fragments.append("Recalled prior solution")
            if baseline and rounds < baseline:
                fragments.append(f"completed in {rounds}r vs baseline {baseline}r")
            else:
                fragments.append(f"completed in {rounds} round{'s' if rounds != 1 else ''}")
        elif not had_episode and action_count == 1 and exit_reason == "done":
            # Novel task, solved in one shot — nothing to narrate
            pass
        elif not had_episode and rounds >= 4:
            # Hard exploration — note the effort
            failures = sum(1 for r in truth.records
                          if r.kind == RecordKind.TOOL_RESULT and r.success is False)
            if failures > 0:
                fragments.append(f"Explored {rounds} rounds")
                fragments.append(f"recovered from {failures} dead end{'s' if failures != 1 else ''}")
            # else: routine multi-step, not interesting enough to narrate

        # Only emit if there's something worth saying
        if not fragments:
            return

        narrative = " · ".join(fragments)
        evt = {
            "event": "adaptation_log",
            "narrative": narrative,
            "had_episode": had_episode,
            "stale_escaped": stale_escaped,
            "rounds": rounds,
        }
        msg = Message(type=MessageType.SYSTEM, sender="system", receiver="user",
                      content="__TOOL_EVENT__" + _json_al.dumps(evt, ensure_ascii=False))
        orch._notify(msg)
    except Exception:
        pass


def _fire_serendipity(orch, truth: ConversationTruth, user_input: str):
    """Fire-and-forget: harvest trace, discover insight, push via WS if valuable."""
    try:
        from educe.core.serendipity import ExecutionTrace, discover_insight, should_surface

        # Harvest execution trace from ConversationTruth records
        trace = ExecutionTrace(user_intent=user_input)
        for rec in truth.records:
            if rec.kind == RecordKind.TOOL_RESULT:
                cmd_hint = rec.action_target or ""
                trace.commands.append({
                    "cmd": cmd_hint,
                    "stdout": rec.text[:600] if rec.text else "",
                    "stderr": "",
                })

        if not trace.commands:
            return

        # Get model client
        model_cfg = orch.config.default_model
        from educe.models.router import ModelClient
        client = ModelClient(api_key=model_cfg.api_key, base_url=model_cfg.base_url)

        async def _run():
            # Context-validity: only surface if this is still the active request
            _ctx_id = orch.context.metadata.get("_last_request_input", "")
            insight = await discover_insight(trace, client, model_cfg.model)
            # Check context hasn't moved on (user sent another message)
            if orch.context.metadata.get("_last_request_input", "") != _ctx_id:
                log.debug("serendipity | stale context, discarding insight")
                return
            if should_surface(insight):
                import json as _js
                evt = {
                    "type": "tool_event",
                    "event": "serendipity_insight",
                    "insight": insight.insight,
                    "offer": insight.offer,
                    "severity": insight.severity,
                    "confidence": insight.confidence,
                }
                msg = Message(type=MessageType.SYSTEM, sender="system", receiver="user",
                              content="__TOOL_EVENT__" + _js.dumps(evt, ensure_ascii=False))
                orch._notify(msg)
                log.info("serendipity | surfaced: %s (conf=%.2f)", insight.insight[:60], insight.confidence)

        # Fire and forget — never block
        loop = asyncio.get_event_loop()
        loop.create_task(_run())
    except Exception as e:
        log.debug("serendipity fire failed: %s", str(e)[:100])
