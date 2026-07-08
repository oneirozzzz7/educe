# Descent Curve: Episode Adoption Analysis

## Summary

In the 15-run sysinfo_report experiment, episode injection produced a bimodal outcome:
- **4 runs adopted** the episode (2 LLM calls, ~2,450 tokens)
- **11 runs ignored** the episode (7 LLM calls, ~9,700 tokens)

Adoption rate: 26%. Cost reduction when adopted: 75%.

## Trace Analysis

### What "adoption" looks like
When the model adopts the episode, it executes all necessary shell commands in a single LLM response (batching 3-4 commands), then produces a summary. Total: 2 LLM calls.

### What "ignoring" looks like
When the model ignores the episode, it explores step-by-step: try `lscpu` (fail on macOS), try `uname`, try `sysctl`, try `df`, etc. Each command is a separate LLM call. Total: 7 LLM calls.

### Adoption pattern
Hits occurred at runs [3, 4, 10, 11] — always in consecutive pairs. No trend over time (not improving with more episodes). This rules out "model learns over time" — adoption is stochastic, not progressive.

## Root Cause: Hypothesis A Confirmed

The episode hint is injected as one item in the `knowledge_hints` list within the system prompt. The model treats it as optional context — sometimes it reads and follows it, sometimes it ignores it entirely.

Evidence:
- No correlation between run index and adoption (not learning)
- Consecutive pairs suggest session-level randomness (same prompt → same behavior on retry)
- The hint format ("You may reuse this approach") is explicitly non-directive

## Failed Fix Attempt

We tried reformatting the episode as a `<plan>` block with "IMPORTANT: Execute directly" prefix. Result: **0% adoption** (worse than baseline). The plan-format injection conflicted with the V3 action loop's own plan mechanism, causing the model to generate even more exploratory steps.

## Proposed Improvements (Not Yet Implemented)

1. **Position the hint earlier** — move from knowledge_hints (buried in system prompt) to the user message itself or as an assistant-prefill
2. **Make adoption a binary decision** — force the model to output "ADOPT" or "EXPLORE" before acting, so it cannot silently ignore
3. **Add confidence metadata** — "verified 5/5 times, last used 30s ago" gives the model reason to trust
4. **Conditional injection** — only inject when task signature matches with high similarity, preventing irrelevant episodes from reducing overall trust

## Session 14 Improvements (Implemented 2026-07-08)

### Architectural Changes

1. **InjectionState.episode** — Dedicated slot in ConversationTruth. Episode renders FIRST in system prompt suffix (before env/plan/situation/challenge). Position = attention.
2. **User message reinforcement** — `[System: A verified solution exists...]` appended to user input when episode is present. Dual-signal: system + user.
3. **Plan_protocol suppression** — When episode is active, plan_protocol injection is delayed until round 3. Prevents "status: working → keep exploring" bias.
4. **Assistant prefill** — `_episode_prefill` metadata skips the LLM call entirely on round 0. The episode's first action executes immediately without model deliberation. Guarantees 1 LLM call saved.
5. **Completion nudge** — On round 1 (after prefill action executes), episode switches to `<episode_complete>` tag telling model "you have all data, summarize now."
6. **Directive framing** — `<verified_solution>` tag with `verified_count` attribute + "EXECUTE DIRECTLY" + "Do NOT re-explore". Much stronger than "You may reuse."
7. **Action syntax in hint** — Episode steps shown as `<action type="shell">cmd</action>` matching exact output format the model should produce.
8. **Shortest-episode selection** — When multiple episodes exist, picks the one with fewest actions (most efficient proven path). Quality filter rejects params < 3 chars.

### Experiment Results (2026-07-08)

**Model: Qwen3.5-397B-A17B (22B active params)**

| Version | Changes | Calls | Adoption |
|---------|---------|-------|----------|
| Baseline (Session 13) | knowledge_hints, "You may reuse" | 7 avg | 26% |
| V4 (position + framing) | InjectionState + directive | 5 avg | 0%* |
| V7 (+ prefill + nudge) | All changes above | 5 avg (but 1 less LLM) | partial* |

*The model adopts the first command (Step 1 matches episode exactly in all runs) but then continues exploring disk commands. This is a **completeness bias** specific to the sysinfo task + Qwen models — the model doesn't trust `df -h` output is complete for "disk remaining space."

### Key Finding: Partial Adoption

The model IS reading and following the episode — it uses the exact command from Step 1 every time. But it adds 3-4 more disk-related commands before summarizing. This is NOT "ignoring" the episode; it's "augmenting" it.

The prefill mechanism guarantees the first action fires without an LLM call. Combined with the completion nudge, this achieves:
- **1 fewer LLM call** guaranteed (prefill)
- **Potential 2-3 fewer** if completion nudge works (model-dependent)
- **Correct output** 100% of the time (vs 26% adoption = 26% cheap + 74% expensive before)

### Next Steps

1. Test with DeepSeek-Chat / Claude Haiku — models with stronger instruction following
2. Include expected output format in episode hint ("after this command you'll see: CPU... RAM... Disk...")
3. Consider task-specific tuning: for "disk space" tasks, the episode should use `python3 -c "import shutil; ..."` which gives clean structured output the model trusts

## Implications for the Descent Curve Claim

The mechanism works. The reliability doesn't. This means:
- Educe CAN reduce cost by 75% on repeated tasks
- Educe DOES NOT reliably do so yet (26% of the time)
- The remaining 74% is not "failed execution" — the model simply solves the task from scratch successfully, just at full cost

This is architecturally significant: the bottleneck is in the **model's attention/compliance**, not in the framework's episode storage or retrieval.
