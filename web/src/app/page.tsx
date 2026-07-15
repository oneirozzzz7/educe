"use client";

import { useReducer, useRef, useEffect, useState } from "react";
import { reducer, INITIAL_STATE, type AppState, type AppEvent, type PendingAction } from "@/lib/state";
import { mapWsMessage } from "@/lib/ws-handler";
import { createWS, API_HOST, type ServerMessage } from "@/lib/ws";
import { WorkbenchShell } from "@/components/workbench-shell";
import { ActivityFeed } from "@/components/activity-feed";
import { DebugPanel } from "@/components/debug-panel";
import { Sidebar, type SidebarRef } from "@/components/sidebar";
import { SettingsModal } from "@/components/settings-modal";
import { EvolutionStatusPanel } from "@/components/evolution-status";
import { EvolutionBar } from "@/components/evolution-bar";
import { FeedbackButton } from "@/components/feedback-button";
import { FileRefPicker, ReferencedFilesBar } from "@/components/file-ref-picker";
import { ToolStreamCard } from "@/components/tool-stream-card";
import { DecisionCard } from "@/components/decision-card";
import { ProposeCard, ReflexBubble } from "@/components/evolution-card";
import { CognitiveLed } from "@/components/cognitive-led";
import { EpisodeCrystal, CrystalCounter } from "@/components/episode-crystal";
import { SavingsTicker } from "@/components/savings-ticker";
import { ReflectionCard } from "@/components/reflection-card";

// ═══ Main Page ═══

export default function Home() {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const [showEvolution, setShowEvolution] = useState(false);
  const [showReflection, setShowReflection] = useState(false);
  const [crystalFired, setCrystalFired] = useState(false);
  const [referencedFiles, setReferencedFiles] = useState<string[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const [ghostText, setGhostText] = useState("");
  const wsRef = useRef<ReturnType<typeof createWS> | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sidebarRef = useRef<SidebarRef>(null);
  const knownInstructions = useRef<string[]>([]);

  const { events, stream, phase, pendingConfirm, pendingDecisions, connected, model, toolStreams, pendingPropose, reflexBubble } = state;
  const isBuilding = phase === "building";
  const isThinking = stream.thinking;

  // ── Fetch known instructions for ghost autocomplete ──
  useEffect(() => {
    fetch(`http://${API_HOST}/api/completions`)
      .then(r => r.json())
      .then(d => { knownInstructions.current = d.instructions || []; })
      .catch(() => {});
  }, []);

  // ── WebSocket ──
  useEffect(() => {
    let sid = localStorage.getItem("educe_session_id");
    if (!sid) {
      sid = crypto.randomUUID?.() ?? Date.now().toString(36);
      localStorage.setItem("educe_session_id", sid);
    }
    dispatch({ type: "SET_SESSION_ID", value: sid });
    const ws = createWS(sid);
    wsRef.current = ws;

    ws.onConnect(() => {
      dispatch({ type: "SET_CONNECTED", value: true });
      fetch(`http://${API_HOST}/api/status`).then(r => r.json()).then(d => {
        dispatch({ type: "SET_MODEL", value: d.model || "" });
      }).catch(() => {});
    });
    ws.onDisconnect(() => dispatch({ type: "SET_CONNECTED", value: false }));
    ws.onMessage((msg: ServerMessage) => {
      const actions = mapWsMessage(msg);
      if (!actions) return;
      if (Array.isArray(actions)) { actions.forEach(a => dispatch(a)); }
      else { dispatch(actions); }
    });

    return () => { ws.close(); };
  }, []);

  useEffect(() => { if (!isThinking) return; const t = setInterval(() => dispatch({ type: "TICK_THINKING" }), 1000); return () => clearInterval(t); }, [isThinking]);
  useEffect(() => { if (!isBuilding) return; const t = setInterval(() => dispatch({ type: "TICK_BUILD" }), 1000); return () => clearInterval(t); }, [isBuilding]);
  useEffect(() => { document.body.dataset.phase = phase; }, [phase]);

  // ── Crystal trigger: first completed task = system just learned ──
  useEffect(() => {
    if (state.adaptationLog && !crystalFired) setCrystalFired(true);
  }, [state.adaptationLog, crystalFired]);

  // ── Actions ──
  function send(text: string) {
    if (!text.trim()) return;
    dispatch({ type: "APPEND_EVENT", event: { type: "user_input", ts: Date.now() / 1000, content: text.trim() } });
    wsRef.current?.sendRaw({ message: text.trim(), file_ids: [], referenced_files: referencedFiles });
    setReferencedFiles([]);
    setShowFilePicker(false);
    setGhostText("");
    if (inputRef.current) {
      inputRef.current.value = "";
      inputRef.current.style.height = "auto";
      inputRef.current.focus();
    }
  }

  function handleConfirm() {
    const supplement = document.querySelector<HTMLTextAreaElement>(".confirm-card-input");
    const note = supplement?.value?.trim() || "";
    wsRef.current?.sendRaw({ type: "action_confirm_response", decision: "confirm", note });
    dispatch({ type: "ACTION_CONFIRMED" });
  }

  function handleCancel() {
    wsRef.current?.sendRaw({ type: "action_confirm_response", decision: "cancel" });
    dispatch({ type: "ACTION_CANCELLED" });
  }

  function handleNewChat() {
    const newSid = crypto.randomUUID?.() ?? Date.now().toString(36);
    localStorage.setItem("educe_session_id", newSid);
    window.location.reload();
  }

  function handleSelectSession(task: any) {
    if (task?.id) {
      localStorage.setItem("educe_session_id", task.id);
      window.location.reload();
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    const val = e.currentTarget.value;
    // Tab accepts ghost autocomplete
    if (e.key === "Tab" && ghostText) {
      e.preventDefault();
      // If ghost shows "→ full_instruction", replace entire input with the instruction
      const full = ghostText.startsWith(" → ")
        ? ghostText.slice(3)
        : val + ghostText;
      e.currentTarget.value = full;
      setGhostText("");
      e.currentTarget.style.height = "auto";
      e.currentTarget.style.height = Math.min(e.currentTarget.scrollHeight, 140) + "px";
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !showFilePicker && !val.match(/@[/~]\S*$/)) { e.preventDefault(); send(val); }
  }

  function handleInputChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const el = e.target;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";

    const val = el.value;
    const atMatch = val.match(/@(\S*)$/);
    if (atMatch) {
      setShowFilePicker(true);
      setFileQuery(atMatch[1]);
    } else {
      setShowFilePicker(false);
    }
    // Ghost autocomplete from episode memory — personal history recall
    if (val.length >= 2 && !atMatch) {
      const lowerVal = val.toLowerCase();
      // First try exact prefix (fastest, most natural)
      let match = knownInstructions.current.find(
        inst => inst.toLowerCase().startsWith(lowerVal) && inst.length > val.length
      );
      // Fallback: fuzzy — all input chars appear in order within the instruction
      if (!match && val.length >= 3) {
        match = knownInstructions.current.find(inst => {
          if (inst.length <= val.length) return false;
          const lowerInst = inst.toLowerCase();
          let pos = 0;
          for (const ch of lowerVal) {
            pos = lowerInst.indexOf(ch, pos);
            if (pos === -1) return false;
            pos++;
          }
          return true;
        });
      }
      if (match) {
        // Show the full instruction as ghost, letting user see "what they said last time"
        const ghostSuffix = match.startsWith(val) ? match.slice(val.length) : ` → ${match}`;
        setGhostText(ghostSuffix);
      } else {
        setGhostText("");
      }
    } else {
      setGhostText("");
    }
  }

  function handleDecisionSubmit(choices: { question: string; choice: string }[]) {
    wsRef.current?.sendRaw({ type: "decision_response", decisions: choices });
    dispatch({ type: "DECISION_SUBMITTED" });
  }

  function handleCalibrate(action: "confirm" | "dismiss" | "snooze", eventId: string) {
    wsRef.current?.sendRaw({ type: "calibrate", action, event_id: eventId });
    dispatch({ type: "DISMISS_PROPOSE" });
  }

  function handleCancelTool(id: string) {
    wsRef.current?.sendRaw({ type: "tool_cancel", id, reason: "user" });
    dispatch({ type: "TOOL_CANCEL", id });
  }

  function handleEventClick(_event: AppEvent, idx: number) {
    dispatch({ type: "EXPAND_EVENT", idx });
  }

  // ── Elapsed time (for status bar) ──
  const elapsed = isThinking ? stream.thinkingElapsed : isBuilding ? stream.buildElapsed : 0;

  // ── Render ──
  return (
    <>
      <WorkbenchShell
        sidebarOpen={state.sidebarOpen}
        debugOpen={state.debugOpen}
        sidebar={
          <Sidebar
            ref={sidebarRef}
            collapsed={!state.sidebarOpen}
            onCollapse={() => dispatch({ type: "TOGGLE_SIDEBAR" })}
            onTaskSelect={handleSelectSession}
            onNewTask={handleNewChat}
            activeSessionId={state.sessionId}
            onOpenSettings={() => dispatch({ type: "TOGGLE_SETTINGS" })}
          />
        }
        commandRail={
          <CommandRail
            state={state}
            events={events}
            toolStreams={toolStreams}
            isThinking={isThinking}
            isBuilding={isBuilding}
            pendingConfirm={pendingConfirm}
            pendingDecisions={pendingDecisions}
            pendingPropose={pendingPropose}
            reflexBubble={reflexBubble}
            elapsed={elapsed}
            connected={connected}
            model={model}
            referencedFiles={referencedFiles}
            showFilePicker={showFilePicker}
            fileQuery={fileQuery}
            inputRef={inputRef}
            onSend={send}
            onConfirm={handleConfirm}
            onCancel={handleCancel}
            onKeyDown={handleKeyDown}
            onInputChange={handleInputChange}
            onCancelTool={handleCancelTool}
            onToggleDebug={() => dispatch({ type: "TOGGLE_DEBUG" })}
            onToggleEvolution={() => setShowEvolution(true)}
            onOpenReflection={() => setShowReflection(true)}
            onUnfoldExecute={() => dispatch({ type: "UNFOLD_EXECUTE" })}
            onFileSelect={(path) => {
              if (path.endsWith("/")) {
                // Directory selected — drill down, keep picker open
                setFileQuery(path);
                setShowFilePicker(true);
                if (inputRef.current) {
                  inputRef.current.value = `@${path}`;
                  inputRef.current.focus();
                }
              } else {
                // File selected — attach
                setReferencedFiles(prev => prev.includes(path) ? prev : [...prev, path]);
                setShowFilePicker(false);
                if (inputRef.current) {
                  inputRef.current.value = inputRef.current.value.replace(/@\S*$/, "");
                  inputRef.current.focus();
                }
              }
            }}
            onRemoveFile={(f) => setReferencedFiles(prev => prev.filter(x => x !== f))}
            onCloseFilePicker={() => setShowFilePicker(false)}
            onEventClick={handleEventClick}
            onDecisionSubmit={handleDecisionSubmit}
            onCalibrate={handleCalibrate}
            ghostText={ghostText}
            onDismissCuriosity={() => dispatch({ type: "CURIOSITY_PROMPT", instruction: "", timesSeen: 0 })}
            onCancelTurn={() => wsRef.current?.sendRaw({ type: "cancel" })}
          />
        }
        debugPanel={
          <DebugPanel
            open={state.debugOpen}
            events={state.debugEvents}
            onClose={() => dispatch({ type: "TOGGLE_DEBUG" })}
          />
        }
      />

      {/* Overlays */}
      {state.showSettings && (
        <SettingsModal open={true} onClose={() => dispatch({ type: "TOGGLE_SETTINGS" })} model={model} onModelChange={m => dispatch({ type: "SET_MODEL", value: m })} />
      )}
      <EvolutionStatusPanel open={showEvolution} onClose={() => setShowEvolution(false)} />
      <ReflectionCard open={showReflection} onClose={() => setShowReflection(false)} />
      <FeedbackButton sessionId={state.sessionId} />
      <EpisodeCrystal fire={crystalFired} />
    </>
  );
}

// ═══ Command Rail ═══

interface CommandRailProps {
  state: AppState;
  events: AppEvent[];
  toolStreams: Record<string, any>;
  isThinking: boolean;
  isBuilding: boolean;
  pendingConfirm: PendingAction[] | null;
  pendingDecisions: { question: string; options: string[] }[] | null;
  pendingPropose: AppState["pendingPropose"];
  reflexBubble: AppState["reflexBubble"];
  elapsed: number;
  connected: boolean;
  model: string;
  referencedFiles: string[];
  showFilePicker: boolean;
  fileQuery: string;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onCancelTool: (id: string) => void;
  onToggleDebug: () => void;
  onToggleEvolution: () => void;
  onOpenReflection: () => void;
  onUnfoldExecute: () => void;
  onFileSelect: (path: string) => void;
  onRemoveFile: (f: string) => void;
  onCloseFilePicker: () => void;
  onEventClick: (event: AppEvent, idx: number) => void;
  onDecisionSubmit: (choices: { question: string; choice: string }[]) => void;
  onCalibrate: (action: "confirm" | "dismiss" | "snooze", eventId: string) => void;
  onDismissCuriosity: () => void;
  onCancelTurn: () => void;
  ghostText: string;
}

function CommandRail({
  state, events, toolStreams, isThinking, isBuilding, pendingConfirm,
  pendingDecisions, pendingPropose, reflexBubble,
  elapsed, connected, model, referencedFiles, showFilePicker, fileQuery,
  inputRef, onSend, onConfirm, onCancel, onKeyDown, onInputChange,
  onCancelTool, onToggleDebug, onToggleEvolution, onOpenReflection, onUnfoldExecute, onFileSelect, onRemoveFile,
  onCloseFilePicker, onEventClick, onDecisionSubmit, onCalibrate, onDismissCuriosity, onCancelTurn, ghostText,
}: CommandRailProps) {
  return (
    <>
      {/* Top bar — model + settings on right */}
      <div className="flex items-center px-4 py-2 shrink-0" style={{ borderBottom: "1px solid var(--border-0)" }}>
        {/* Cognitive LED — click to open Reflection */}
        <span onClick={() => onOpenReflection()} style={{ cursor: "pointer" }}>
          <CognitiveLed
            mode={state.activeEpisode ? "recall" : isThinking ? "thinking" : state.adaptationLog ? "adapting" : "idle"}
            episodesUsed={state.episodesApplied}
          />
        </span>
        {/* Savings Ticker — cumulative value */}
        <SavingsTicker totalSaved={state.totalSavingsSteps} lastDelta={state.lastSavingsDelta} />
        {/* Crystal Counter — accumulated episodes */}
        <CrystalCounter count={state.episodesApplied} />
        <span className="flex items-center gap-1.5 ml-auto" style={{ fontSize: 11, color: "var(--text-3)" }}>
          <span className="w-[5px] h-[5px] rounded-full" style={{ background: connected ? "var(--pass)" : "var(--fail)" }} />
          {model || "No model"}
        </span>
        <button onClick={onToggleDebug} className="ml-3 px-1.5 py-0.5 rounded transition-all hover:bg-[var(--surface-2)]" style={{ fontSize: 10, color: "var(--text-3)", background: "none", border: "none", cursor: "pointer", fontFamily: "'Geist Mono', monospace" }}>
          &gt;_
        </button>
      </div>

      {/* Activity Feed */}
      <ActivityFeed
        events={events}
        expandedEventIdx={state.expandedEventIdx}
        onEventClick={onEventClick}
        toolStreams={toolStreams}
        isThinking={isThinking}
        isBuilding={isBuilding}
        onCancelTool={onCancelTool}
        sessionId={state.sessionId}
        codeFiles={state.codeFiles}
        streamCode={state.stream.code}
        activeEpisode={state.activeEpisode}
        lastSavings={state.lastSavings}
        thinkingElapsed={state.stream.thinkingElapsed}
        dejaVu={state.dejaVu}
        adaptationLog={state.adaptationLog}
        intentStages={state.intentStages}
        serendipityInsight={state.serendipityInsight}
        unfoldPlan={state.unfoldPlan}
        onUnfoldExecute={onUnfoldExecute}
        onSendMessage={onSend}
      />

      {/* Stall warning — shows when thinking takes too long */}
      {isThinking && elapsed >= 30 && (
        <div className="animate-fade-in flex items-center gap-2 px-4 py-2" style={{ borderTop: "1px solid var(--border-0)", fontSize: 11, color: "var(--fail)" }}>
          <span>Taking longer than expected ({elapsed}s).</span>
          <button
            className="px-2 py-0.5 rounded text-[10px] font-medium"
            style={{ background: "var(--fail-dim)", color: "var(--fail)", border: "none", cursor: "pointer" }}
            onClick={() => {
              const lastInput = events.filter(e => e.type === "user_input").pop();
              if (lastInput?.content) onSend(lastInput.content);
            }}
          >Retry</button>
          <button
            className="px-2 py-0.5 rounded text-[10px]"
            style={{ color: "var(--text-3)", background: "none", border: "none", cursor: "pointer" }}
            onClick={() => onCancelTurn()}
          >Cancel</button>
        </div>
      )}

      {/* Pending Decisions (inline, above input) */}
      {pendingDecisions && (
        <div style={{ padding: "8px 12px", borderTop: "1px solid var(--border-0)" }}>
          <DecisionCard decisions={pendingDecisions} onSubmit={onDecisionSubmit} />
        </div>
      )}

      {/* Pending Propose (inline, above input) */}
      {pendingPropose && (
        <div style={{ padding: "8px 12px", borderTop: "1px solid var(--border-0)" }}>
          <ProposeCard
            eventId={pendingPropose.eventId}
            phrase={pendingPropose.phrase}
            cause={pendingPropose.cause}
            confidence={pendingPropose.confidence}
            organ={pendingPropose.organ}
            onCalibrate={onCalibrate}
          />
          {reflexBubble && (
            <div style={{ marginTop: 8 }}>
              <ReflexBubble phrase={reflexBubble.phrase} />
            </div>
          )}
        </div>
      )}

      {/* Pending Confirm — compact inline bar */}
      {pendingConfirm && (
        <div style={{ padding: "6px 0", flexShrink: 0 }}>
          <div style={{ maxWidth: 960, margin: "0 auto", padding: "0 40px" }}>
            <div className="flex items-center gap-3 px-4 py-2.5 rounded-lg" style={{ background: "var(--surface-1)", border: "1px solid var(--border-1)" }}>
              <span style={{ fontSize: 12, color: "var(--accent)", fontWeight: 500, flexShrink: 0 }}>Confirm</span>
              <span className="flex-1 truncate" style={{ fontSize: 12, color: "var(--text-2)" }}>
                {pendingConfirm.map(a => a.display).join("; ").slice(0, 100)}
              </span>
              <button className="px-3 py-1 rounded-md text-[12px] font-medium transition-all hover:opacity-80" style={{ background: "var(--accent)", color: "#fff" }} onClick={onConfirm}>Run</button>
              <button className="px-3 py-1 rounded-md text-[12px] transition-all hover:bg-[var(--surface-2)]" style={{ color: "var(--text-3)", border: "1px solid var(--border-1)" }} onClick={onCancel}>Skip</button>
            </div>
          </div>
        </div>
      )}

      {/* Input Area */}
      <div style={{ padding: "8px 0 12px", flexShrink: 0 }}>
        <div style={{ maxWidth: 960, margin: "0 auto", padding: "0 40px" }}>
        <EvolutionBar />
        {state.curiosityPrompt && !isThinking && (
          <div className="animate-fade-in flex items-center gap-2 px-1 py-1.5 mb-1 rounded-lg" style={{ fontSize: 11, color: "var(--text-2)", background: "var(--surface-1)" }}>
            <span style={{ color: "#22d3ee", fontSize: 14, fontWeight: 600 }}>?</span>
            <span>Done this {state.curiosityPrompt.timesSeen}× — want it to be one-tap?</span>
            <button
              className="px-2 py-0.5 rounded text-[10px] font-medium"
              style={{ background: "rgba(52,211,153,0.15)", color: "#34d399", border: "none", cursor: "pointer" }}
              onClick={() => onSend(state.curiosityPrompt!.instruction)}
            >Yes</button>
            <button
              className="px-2 py-0.5 rounded text-[10px]"
              style={{ color: "var(--text-3)", background: "none", border: "none", cursor: "pointer" }}
              onClick={() => onDismissCuriosity()}
            >Later</button>
          </div>
        )}
        <ReferencedFilesBar files={referencedFiles} onRemove={onRemoveFile} />
        <div style={{ position: "relative" }}>
          {showFilePicker && (
            <FileRefPicker
              query={fileQuery}
              onSelect={onFileSelect}
              onClose={onCloseFilePicker}
            />
          )}
          <textarea
            ref={inputRef}
            className="main-input"
            placeholder={isBuilding ? "构建中... 可以补充想法" : state.placeholderHint || "描述你想做的东西..."}
            onKeyDown={onKeyDown}
            onChange={onInputChange}
            rows={1}
          />
          {ghostText && (
            <span style={{
              position: "absolute", top: 16, left: 16,
              pointerEvents: "none", color: "var(--text-3)", opacity: 0.4,
              fontFamily: "inherit", fontSize: 14, lineHeight: "1.6",
              whiteSpace: "pre-wrap",
            }}>
              <span style={{ visibility: "hidden" }}>{inputRef.current?.value || ""}</span>
              <span>{ghostText}</span>
            </span>
          )}
          <button
            className="send-btn"
            onClick={() => inputRef.current && onSend(inputRef.current.value)}
          >
            &rsaquo;
          </button>
        </div>
        </div>
      </div>
    </>
  );
}
