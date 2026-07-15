/**
 * WebSocket 消息 → Action 映射
 *
 * 纯函数：接收 WS 消息，返回 Action（或 null 表示忽略）。
 */
import type { Action, AppEvent, PendingAction } from "./state";

export function mapWsMessage(msg: any): Action | Action[] | null {
  const type = msg.type;

  // ── status ──
  if (type === "status") {
    switch (msg.content) {
      case "thinking":
        return { type: "THINKING_START" };
      case "pipeline_start":
        return { type: "BUILD_START" };
      case "idle":
        return { type: "IDLE" };
      default:
        return null;
    }
  }

  // ── request_complete（请求处理完毕 + savings 数据）──
  if (type === "request_complete") {
    return {
      type: "REQUEST_COMPLETE",
      wallMs: msg.wall_ms || 0,
      rounds: msg.rounds || 0,
      episodeBaseline: msg.episode_baseline || 0,
      episodeVerified: msg.episode_verified || 0,
      episodeUsed: msg.episode_used || false,
    };
  }

  // ── debug_event（结构化日志实时推送）──
  if (type === "debug_event") {
    const evt = msg.event || {};
    const actions: Action[] = [{ type: "DEBUG_EVENT", event: { ...evt, ts: Date.now() / 1000 } }];
    // model_called = LLM 开始思考 → 显示 thinking dots
    if (evt.name === "model_called") {
      actions.push({ type: "THINKING_START" });
    }
    return actions;
  }

  // ── chunk（实时文字/代码流）──
  if (type === "chunk") {
    return { type: "STREAM_CHUNK", content: msg.content || "" };
  }

  // ── agent_message ──
  if (type === "agent_message" && msg.msg_type !== "handoff") {
    const content: string = msg.content || "";
    const hasFiles = msg.has_files || false;

    if (hasFiles || content.includes("```filepath:") || (content.includes("<!DOCTYPE") && content.length > 500)) {
      const codeMatch = content.match(/```filepath:([^\n]+)\n([\s\S]*?)```/);
      if (codeMatch) {
        return [
          { type: "FILE_WRITTEN", fileName: codeMatch[1].trim(), size: codeMatch[2].length },
          { type: "STREAM_CODE_UPDATE", code: codeMatch[2] },
        ];
      }
      return { type: "STREAM_CODE_UPDATE", code: content };
    }

    // result 消息是工具状态信号（"✓ shell"/"✗ read_file"），不作为 AI 回复
    if (msg.msg_type === "result") {
      return null;
    }

    // system 消息 → 追加为事件
    if (msg.msg_type === "system") {
      const event: AppEvent = { type: "ai_reply", ts: Date.now() / 1000, content, render_hint: msg.render_hint || "" };
      return { type: "APPEND_EVENT", event };
    }
    return null;
  }

  // ── tool_start/tool_chunk/tool_end（流式工具事件）──
  if (type === "tool_start") {
    return { type: "TOOL_START", id: msg.id, tool: msg.tool, meta: msg.meta || {} };
  }
  if (type === "tool_chunk") {
    return { type: "TOOL_CHUNK", id: msg.id, stream: msg.stream, data: msg.data };
  }
  if (type === "tool_end") {
    return { type: "TOOL_END", id: msg.id, result: msg.result || {} };
  }
  if (type === "tool_cancel") {
    return { type: "TOOL_CANCEL", id: msg.id };
  }

  // ── intent_stream (cognitive narration stages) ──
  if (type === "intent_stream") {
    return { type: "INTENT_STAGE", stage: msg.stage || "" };
  }

  // ── placeholder_hint (contextual input suggestion) ──
  if (type === "placeholder_hint") {
    return { type: "PLACEHOLDER_HINT", text: msg.text || "" };
  }

  // ── curiosity_prompt (system asks permission) ──
  if (type === "curiosity_prompt") {
    return { type: "CURIOSITY_PROMPT", instruction: msg.instruction || "", timesSeen: msg.times_seen || 0 };
  }

  // ── unfold_plan (visual execution plan for complex requests) ──
  if (type === "unfold_plan") {
    return {
      type: "UNFOLD_PLAN",
      interpretation: msg.interpretation || "",
      steps: (msg.steps || []).map((s: any) => ({
        id: s.id || "",
        title: s.title || "",
        status: s.status || "ready",
        estimate: s.estimate || "",
      })),
      planStatus: msg.status || "ready",
    };
  }

  // ── deja_vu (pre-execution task recognition) ──
  if (type === "deja_vu") {
    return {
      type: "DEJA_VU",
      similarity: msg.similarity || 0,
      bestActions: msg.best_actions || 0,
      timesSeen: msg.times_seen || 0,
      confidence: msg.confidence || "related",
      approach: msg.approach || "",
      lastSeenAgo: msg.last_seen_ago || 0,
      skeleton: msg.skeleton ? { actions: msg.skeleton.actions || [], outputSample: msg.skeleton.output_sample || "" } : null,
    };
  }

  // ── episode_activated (system uses prior experience) ──
  if (type === "episode_activated") {
    return {
      type: "EPISODE_ACTIVATED",
      episode: msg.episode || null,
    };
  }

  // ── evolution_propose/crystallize/reflex_bubble ──
  if (type === "evolution_propose") {
    return {
      type: "EVOLUTION_PROPOSE",
      eventId: msg.event_id,
      phrase: msg.phrase || "",
      cause: msg.cause || "",
      confidence: msg.confidence || 0,
      organ: msg.organ || { family: "", id: null },
    };
  }
  if (type === "evolution_crystallize") {
    return { type: "EVOLUTION_CRYSTALLIZE", eventId: msg.event_id };
  }
  if (type === "reflex_bubble") {
    return { type: "REFLEX_BUBBLE", phrase: msg.phrase || "" };
  }

  // ── tool_event ──
  if (type === "tool_event") {
    const evt = msg;

    if (evt.event === "step_code_content" && evt.code) {
      return { type: "STREAM_CODE_UPDATE", code: evt.code };
    }

    if (evt.event === "version_saved" && evt.version) {
      return { type: "VERSION_SAVED", version: evt.version };
    }

    if (evt.event === "action_detail") {
      const event: AppEvent = {
        type: "action_detail",
        ts: Date.now() / 1000,
        name: evt.name || evt.action_type || "action",
        summary: evt.summary || evt.command || evt.label || "done",
        action_type: evt.action_type,
        label: evt.label,
        command: evt.command,
        output_preview: evt.output_preview,
        success: evt.success,
        elapsed_ms: evt.elapsed_ms,
        retried: evt.retried,
        from_episode: evt.from_episode || false,
      };
      return { type: "APPEND_EVENT", event };
    }

    if (evt.event === "action_result") {
      const event: AppEvent = {
        type: "action_result",
        ts: Date.now() / 1000,
        name: evt.name || evt.action_type || "result",
        summary: evt.summary || "",
        action_type: evt.action_type,
        output: evt.output,
        success: evt.success,
      };
      return { type: "APPEND_EVENT", event };
    }

    if (evt.event === "transcript") {
      const event: AppEvent = {
        type: "transcript",
        ts: Date.now() / 1000,
        phase: evt.phase,
        role: evt.role,
        content: evt.content,
        elapsed: evt.elapsed,
      };
      return { type: "APPEND_EVENT", event };
    }

    if (evt.event === "write_file_result" && evt.file) {
      return { type: "FILE_WRITTEN", fileName: evt.file, size: evt.size || 0 };
    }

    if (evt.event === "artifact_produced" || evt.type === "artifact_produced") {
      const event: AppEvent = {
        type: "artifact_produced",
        ts: Date.now() / 1000,
        path: evt.path,
        filename: evt.filename,
        size: evt.size,
        mode: evt.mode,
      };
      return { type: "APPEND_EVENT", event };
    }

    if (evt.event === "run_result") {
      const output: string = evt.output || "";
      // Suppress node verification noise for browser-only code (always false positives)
      const isFalsePositive = !evt.success && (
        /ERR_REQUIRE_ESM|ERR_UNKNOWN_FILE_EXTENSION|Cannot use import|import\.meta/i.test(output) ||
        /node:internal/i.test(output) ||
        /ReferenceError.*(document|window|canvas|navigator|localStorage|requestAnimationFrame|alert|confirm)/i.test(output)
      );
      if (isFalsePositive) {
        return null; // swallow — don't show to user
      }
      if (evt.success) {
        return null; // "验证通过" is also noise — user sees the preview
      }
      const event: AppEvent = {
        type: "transcript",
        ts: Date.now() / 1000,
        content: `验证失败: ${output.slice(0, 100)}`,
        elapsed: 0,
      };
      return [
        { type: "APPEND_EVENT", event },
        ...(output ? [{ type: "STREAM_RUN_OUTPUT" as const, output }] : []),
      ];
    }

    if (evt.event === "adaptation_log") {
      return {
        type: "ADAPTATION_LOG",
        narrative: evt.narrative || "",
        hadEpisode: evt.had_episode || false,
        staleEscaped: evt.stale_escaped || false,
        rounds: evt.rounds || 0,
      };
    }

    if (evt.event === "serendipity_insight") {
      return {
        type: "SERENDIPITY_INSIGHT",
        insight: evt.insight || "",
        offer: evt.offer || null,
        severity: evt.severity || "info",
        confidence: evt.confidence || 0,
      };
    }

    if (evt.event === "build_complete") {
      const event: AppEvent = {
        type: "build_complete",
        ts: Date.now() / 1000,
        files: evt.files || [],
        success: evt.success ?? true,
        tagline: evt.tagline || "",
      };
      return [
        { type: "APPEND_EVENT", event },
        { type: "IDLE" },
      ];
    }

    if (evt.event === "step_plan" && evt.steps) {
      const event: AppEvent = {
        type: "transcript",
        ts: Date.now() / 1000,
        content: `步骤计划: ${evt.total || evt.steps.length}步`,
        step_plan: evt.steps,
      };
      return { type: "APPEND_EVENT", event };
    }

    if (evt.event === "memory_conflict" || evt.type === "memory_conflict") {
      const event: AppEvent = {
        type: "memory_conflict",
        ts: Date.now() / 1000,
        new_entry: evt.new_entry,
        conflicts: evt.conflicts,
      };
      return { type: "APPEND_EVENT", event };
    }

    return null;
  }

  // ── action_confirm_request ──
  if (type === "action_confirm_request") {
    return { type: "ACTION_CONFIRM_REQUEST", actions: msg.actions || [] };
  }

  // ── zero_state（新 session 项目环境检测）──
  if (type === "zero_state") {
    const event: AppEvent = {
      type: "zero_state",
      ts: Date.now() / 1000,
      cwd: msg.cwd,
      project_name: msg.project_name,
      files: msg.files,
      file_count: msg.file_count,
      has_git: msg.has_git,
      has_package: msg.has_package,
      suggestions: msg.suggestions,
    };
    return { type: "APPEND_EVENT", event };
  }

  // ── decision_request（build 路径的协作决策）──
  if (type === "decision_request") {
    return { type: "DECISION_REQUEST", decisions: msg.decisions || [] };
  }

  // ── build_progress ──
  if (type === "build_progress") {
    const event: AppEvent = {
      type: "build_progress",
      ts: Date.now() / 1000,
      step: msg.step || "",
    };
    return { type: "APPEND_EVENT", event };
  }

  // ── state_sync ──
  if (type === "state_sync") {
    return { type: "SYNC_STATE", payload: msg };
  }

  // ── error ──
  if (type === "error") {
    const content = msg.content || msg.message || "未知错误";
    const event: AppEvent = {
      type: "error",
      ts: Date.now() / 1000,
      content,
      kind: msg.kind,
      retryable: msg.retryable,
    };
    return { type: "APPEND_EVENT", event };
  }

  return null;
}
