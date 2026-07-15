"""
Episode Writer — 正常 session 的 episode 保存

在每次成功的用户请求完成后，将 action trace 保存为 episode。
这是让 "越用越快" 核心价值兑现的关键闭环。
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("educe.episode_writer")

EPISODES_DIR = Path(".educe/episodes")


def save_episode_from_session(
    user_input: str,
    action_history: list[dict],
    metadata: dict[str, Any],
    session_id: str = "",
) -> bool:
    """Save a successful action trace as an episode for future recognition.

    Returns True if episode was saved, False if skipped.
    """
    if not action_history:
        return False

    # Don't save if this was already an episode replay
    if metadata.get("_episode_hint"):
        return False

    # Don't save failed sessions (timeout, consecutive failures, errors)
    exit_reason = metadata.get("_exit_reason", "")
    if exit_reason in ("timeout", "consecutive_failures", "llm_timeout", "llm_error"):
        return False

    # Don't save very short inputs (likely greetings/noise)
    if len(user_input.strip()) < 4:
        return False

    # Extract only successful actions (minimal working path)
    actions = []
    seen_params = set()
    for entry in action_history:
        atype = entry.get("type", "")
        params = entry.get("target", "") or entry.get("params", "")
        if not atype or not params or len(params) < 3:
            continue
        # Normalize action types
        if atype in ("shell_exec", "shell_command"):
            atype = "shell"
        # Deduplicate
        if params not in seen_params:
            seen_params.add(params)
            actions.append({"type": atype, "params": params[:200]})

    if not actions:
        return False

    # Build fingerprint for fuzzy matching
    from educe.core.intent_fingerprint import extract_fingerprint
    fingerprint = extract_fingerprint(actions)

    # Avoid saving duplicate episodes (same fingerprint already exists)
    EPISODES_DIR.mkdir(parents=True, exist_ok=True)
    existing_fps = set()
    for f in EPISODES_DIR.glob("episode_*.json"):
        try:
            ep = json.loads(f.read_text())
            existing_fps.add(tuple(sorted(ep.get("fingerprint", []))))
        except Exception:
            pass
    if tuple(sorted(fingerprint)) in existing_fps:
        log.debug("episode_writer | skipped (duplicate fingerprint)")
        return False

    # Build episode
    output_sample = metadata.get("_first_action_output", "")
    final_reply = metadata.get("_last_final_reply", "")

    # Response Frame: for tool-based queries, frame = prefix + {OUTPUT_0}
    # LLM reformats tool output in unpredictable ways, so we can't match substrings.
    # Instead: save a simple frame that presents tool output directly.
    response_frame = ""
    if actions and output_sample:
        # Generate a minimal frame: instruction echo + raw output placeholder
        response_frame = "{OUTPUT_0}"
    elif final_reply and not actions:
        # Pure text response (no tools) — safe to cache entirely
        if len(final_reply) < 500:
            response_frame = final_reply

    episode = {
        "instruction": user_input,
        "actions": actions,
        "action_count": len(actions),
        "llm_calls": metadata.get("_llm_call_count", 0),
        "output_sample": output_sample[:300],
        "response_frame": response_frame,
        "fingerprint": fingerprint,
        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "session_id": session_id[:16],
    }

    # Generate unique filename from instruction hash
    ep_hash = hashlib.md5(user_input.encode()).hexdigest()[:8]
    ep_file = EPISODES_DIR / f"episode_{ep_hash}.json"
    ep_file.write_text(json.dumps(episode, ensure_ascii=False, indent=2))
    log.info("episode_writer | saved: %s (%d actions, fingerprint=%d tokens)",
             ep_file.name, len(actions), len(fingerprint))
    return True
