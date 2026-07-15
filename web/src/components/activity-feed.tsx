"use client";

import { useEffect, useRef, useState } from "react";
import { Check, AlertCircle, Package, ExternalLink, ChevronDown, ChevronUp, FileText, Download, Terminal } from "lucide-react";
import { marked } from "marked";
import { MaturationNote } from "./maturation-note";
import { cn } from "@/lib/utils";
import type { AppEvent, ToolStream } from "@/lib/state";
import { ToolStreamCard } from "./tool-stream-card";
import { DejaVuBanner } from "./deja-vu-banner";
import { InsightPill } from "./insight-pill";
import { UnfoldPlan, type PlanStep } from "./unfold-plan";
import { BuildProgress } from "./build-progress";
import { classifyContent } from "@/lib/content-classifier";
import { API_HOST } from "@/lib/ws";

/** Stream cursor with stall detection — goes from "writing" to "stalled" after 3s idle */
function StreamCursor() {
  const [stalled, setStalled] = useState(false);
  const lastRender = useRef(Date.now());

  useEffect(() => {
    lastRender.current = Date.now();
    setStalled(false);
    const timer = setInterval(() => {
      if (Date.now() - lastRender.current > 3000) {
        setStalled(true);
      }
    }, 1000);
    return () => clearInterval(timer);
  });

  return <span className={`stream-cursor${stalled ? " stalled" : ""}`} />;
}

function WelcomeState({ ambientProject }: { ambientProject?: { name: string; hasGit?: boolean } }) {
  const [pulse, setPulse] = useState<{ patterns: string[]; sessionCount: number; confidence: number } | null>(null);

  useEffect(() => {
    fetch(`http://${API_HOST}/api/pulse`)
      .then(r => r.json())
      .then(d => { if (d.patterns?.length > 0) setPulse(d); })
      .catch(() => {});
  }, []);

  const prompts = pulse?.patterns?.length
    ? pulse.patterns
    : ["查下这台机器的系统信息", "分析当前 git 仓库概况", "帮我写一个 hello world"];


  return (
    <div className="flex flex-col items-center justify-center py-20 select-none" style={{ position: "relative", overflow: "hidden" }}>
      {/* Ambient orbs — living gradient backdrop */}
      <div className="welcome-orb welcome-orb-1" aria-hidden="true" />
      <div className="welcome-orb welcome-orb-2" aria-hidden="true" />

      <div className="welcome-title welcome-stagger welcome-stagger-1 mb-2" style={{ position: "relative" }}>
        Educe
      </div>
      <p className="welcome-stagger welcome-stagger-2 mb-1" style={{ position: "relative", fontSize: 13, color: "var(--text-2)", letterSpacing: "0.03em" }}>
        {pulse && pulse.sessionCount >= 10
          ? "越用越快。试试看。"
          : "给我一个任务，我会记住怎么做。"}
      </p>
      <p className="welcome-stagger welcome-stagger-2 mb-10" style={{ position: "relative", fontSize: 11, color: "var(--text-3)", fontFamily: "'Geist Mono', monospace" }}>
        {ambientProject
          ? `${ambientProject.name}/ · ${ambientProject.hasGit ? "git repo" : "local"}`
          : "重复的事会越来越快"}
      </p>
      <MaturationNote />
      <div className="flex flex-wrap gap-2.5 justify-center welcome-stagger welcome-stagger-3" style={{ maxWidth: 480, position: "relative" }}>
        {prompts.map((prompt, idx) => (
          <button
            key={prompt}
            className="px-4 py-2.5 rounded-xl text-[12px] font-medium transition-all hover:scale-[1.03] hover:border-[var(--accent)]"
            style={{
              background: "rgba(30,30,36,0.8)",
              color: "var(--text-1)",
              border: pulse ? "1px solid rgba(34,211,238,0.25)" : "1px solid var(--border-2)",
              backdropFilter: "blur(12px)",
              boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
              transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            }}
            onClick={() => {
              const input = document.querySelector("textarea") as HTMLTextAreaElement;
              if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
                  window.HTMLTextAreaElement.prototype, "value"
                )?.set;
                nativeInputValueSetter?.call(input, prompt);
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.focus();
                // Auto-submit: simulate Enter keypress
                setTimeout(() => {
                  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                }, 50);
              }
            }}
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}

interface ActivityFeedProps {
  events: AppEvent[];
  expandedEventIdx: number | null;
  onEventClick: (event: AppEvent, idx: number) => void;
  toolStreams: Record<string, ToolStream>;
  isThinking: boolean;
  isBuilding?: boolean;
  streamCode?: string;
  onCancelTool?: (id: string) => void;
  sessionId: string;
  codeFiles: string[];
  activeEpisode?: { actionCount: number; baselineLlmCalls: number; verifiedCount: number; prefill: boolean } | null;
  lastSavings?: { wallMs: number; rounds: number; episodeBaseline: number; episodeUsed: boolean } | null;
  thinkingElapsed?: number;
  dejaVu?: { similarity: number; bestActions: number; timesSeen: number; confidence: string; approach: string; lastSeenAgo: number; skeleton?: { actions: { type: string; params: string }[]; outputSample: string } | null } | null;
  adaptationLog?: { narrative: string; hadEpisode: boolean; staleEscaped: boolean; rounds: number } | null;
  intentStages?: string[];
  serendipityInsight?: { insight: string; offer: string | null; severity: string } | null;
  unfoldPlan?: { interpretation: string; steps: { id: string; title: string; status: string; estimate?: string; output?: string }[]; planStatus: string } | null;
  onUnfoldExecute?: () => void;
  onSendMessage?: (text: string) => void;
}

function formatTs(ts: number): string {
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Simple code block that fetches file content */
function CodeBlock({ fileUrl }: { fileUrl: string }) {
  const ref = useRef<HTMLPreElement>(null);

  useEffect(() => {
    fetch(fileUrl)
      .then(r => r.text())
      .then(text => { if (ref.current) ref.current.textContent = text; })
      .catch(() => { if (ref.current) ref.current.textContent = "// Load failed"; });
  }, [fileUrl]);

  return (
    <pre ref={ref} style={{
      fontSize: 12,
      lineHeight: 1.5,
      color: "var(--text-1)",
      fontFamily: "'Geist Mono', monospace",
      whiteSpace: "pre-wrap",
      wordBreak: "break-all",
      margin: 0,
      padding: 12,
      background: "var(--surface-0)",
      borderRadius: 8,
      border: "1px solid var(--border-0)",
      maxHeight: 300,
      overflow: "auto",
    }}>
      Loading...
    </pre>
  );
}

/** User message (right-aligned, minimal) */
function UserBubble({ event }: { event: AppEvent }) {
  const text = event.content || event.text || "";
  return (
    <div className="flex justify-end mb-4 animate-fade-in">
      <div className="user-msg">{text}</div>
    </div>
  );
}

/** AI reply — clean text flow with small icon */
function AiReplyBubble({ event, isExpanded, onToggle }: {
  event: AppEvent;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  let content = event.content || "";
  const renderHint = event.render_hint || "";

  // Strip plan/challenge blocks and internal noise that may leak through
  content = content
    .replace(/<plan>[\s\S]*?<\/plan>/gi, "")
    .replace(/<challenge>[\s\S]*?<\/challenge>/gi, "")
    .replace(/<action[\s\S]*?<\/action>/gi, "")
    .replace(/<verified_solution>[\s\S]*?<\/verified_solution>/gi, "")
    .replace(/<episode_complete>[\s\S]*?<\/episode_complete>/gi, "")
    .replace(/^步骤\s*\d+\/\d+:\s*goal:[\s\S]*?status:\s*\w+\s*/gm, "")
    .trim();

  // Filter out internal system messages that shouldn't be shown as AI replies
  if (/^(应用已有知识|任务类型|开始生成|构建完成|验证通过|步骤计划)/i.test(content)) {
    return null;
  }

  // If after stripping there's nothing left, don't render
  if (!content) return null;

  // Rich card rendering for structured responses (explicit hint or auto-detected)
  const enriched = renderHint ? null : classifyContent(content);
  if (renderHint === "system_info" || renderHint === "git_stats" || (enriched && enriched.type === "kv")) {
    const cardContent = enriched?.type === "kv" ? enriched : null;
    return (
      <div className="mb-4 animate-fade-in">
        <div className="ai-reply">
          <div className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center" style={{ background: "var(--accent-dim)", marginTop: 2 }}>
            <span style={{ fontSize: 11, color: "var(--accent)", fontWeight: 600 }}>E</span>
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            {cardContent ? (
              <RichCard content={content} hint="auto" title={cardContent.title} pairs={cardContent.pairs} />
            ) : (
              <RichCard content={content} hint={renderHint} />
            )}
          </div>
        </div>
      </div>
    );
  }

  const lines = content.split("\n");
  const isLong = lines.length > 8 || content.length > 500;
  const showFull = isExpanded || !isLong;

  return (
    <div className="mb-4 animate-fade-in">
      <div className="ai-reply">
        <div className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center cursor-pointer" onClick={isLong ? onToggle : undefined} style={{ background: "var(--accent-dim)", marginTop: 2 }}>
          <span style={{ fontSize: 11, color: "var(--accent)", fontWeight: 600 }}>E</span>
        </div>
        <div className="ai-reply-content" style={{ flex: 1, minWidth: 0 }}>
          {/* Collapse button at top when expanded */}
          {isLong && showFull && (
            <button
              onClick={onToggle}
              className="flex items-center gap-1 mb-2 transition-colors hover:text-[var(--accent)]"
              style={{ fontSize: 11, color: "var(--text-3)", background: "none", border: "none", cursor: "pointer", padding: "2px 0", fontFamily: "inherit" }}
            >
              <ChevronUp size={11} /> Collapse
            </button>
          )}
          <div
            className="md"
            style={{
              maxHeight: showFull ? "none" : 160,
              overflow: showFull ? "visible" : "hidden",
              maskImage: showFull ? "none" : "linear-gradient(to bottom, black 60%, transparent 100%)",
              WebkitMaskImage: showFull ? "none" : "linear-gradient(to bottom, black 60%, transparent 100%)",
            }}
            dangerouslySetInnerHTML={{ __html: marked.parse(content) as string }}
          />
          {isLong && !showFull && (
            <button
              onClick={onToggle}
              className="flex items-center gap-1 mt-2 transition-colors hover:text-[var(--accent)]"
              style={{ fontSize: 12, color: "var(--text-3)", background: "none", border: "none", cursor: "pointer", padding: "2px 0", fontFamily: "inherit" }}
            >
              <ChevronDown size={12} /> Expand
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Action detail line */
function ActionLine({ event, isExpanded, onToggle }: {
  event: AppEvent;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const success = event.success !== false;
  return (
    <div className="mb-2">
      <div
        className="flex items-center gap-2 py-1.5 px-3 rounded-lg cursor-pointer transition-all hover:bg-[var(--surface-1)]"
        onClick={onToggle}
      >
        {success
          ? <Check size={12} style={{ color: "var(--pass)", flexShrink: 0 }} />
          : <AlertCircle size={12} style={{ color: "var(--fail)", flexShrink: 0 }} />
        }
        <span style={{ fontSize: 11, color: "var(--text-3)", fontFamily: "'Geist Mono', monospace", flexShrink: 0 }}>
          {event.name || event.action_type || "action"}
        </span>
        <span className="truncate" style={{ fontSize: 12, color: "var(--text-2)", fontFamily: "'Geist Mono', monospace" }}>
          {event.summary || event.command || event.label || "done"}
          {event.elapsed_ms != null && event.elapsed_ms > 0 && ` (${event.elapsed_ms}ms)`}
        </span>
        {event.from_episode && (
          <span style={{ fontSize: 9, color: "#22d3ee", background: "rgba(34,211,238,0.1)", padding: "1px 5px", borderRadius: 4, fontWeight: 500, flexShrink: 0 }}>
            exp
          </span>
        )}
        <span className="ml-auto shrink-0" style={{ fontSize: 10, color: "var(--text-3)" }}>{formatTs(event.ts)}</span>
      </div>
      {isExpanded && (
        <div style={{ padding: "4px 0 4px 28px", animation: "expandIn 0.2s ease-out" }}>
          <pre style={{
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--text-1)",
            fontFamily: "'Geist Mono', monospace",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            margin: 0,
            padding: 12,
            background: "var(--surface-0)",
            borderRadius: 8,
            border: "1px solid var(--border-0)",
            maxHeight: 300,
            overflow: "auto",
          }}>
            {event.output_preview || event.result || event.output || event.summary || "done"}
          </pre>
        </div>
      )}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function ArtifactCard({ event }: { event: AppEvent }) {
  const [preview, setPreview] = useState<string | null>(null);
  const downloadUrl = `http://${API_HOST}/api/artifacts/${btoa(event.path || "")}`;

  const handleClick = async () => {
    if (preview !== null) { setPreview(null); return; }
    try {
      const resp = await fetch(downloadUrl);
      const text = await resp.text();
      setPreview(text);
    } catch { setPreview("(无法加载预览)"); }
  };

  return (
    <div className="mb-2">
      <div className="flex items-center gap-2 py-1.5 px-3 rounded-lg cursor-pointer"
           onClick={handleClick}
           style={{ background: "var(--surface-1)", border: "1px solid var(--border-0)" }}>
        <FileText size={14} style={{ color: "var(--accent, #6366f1)", flexShrink: 0 }} />
        <span style={{ fontSize: 12, fontFamily: "'Geist Mono', monospace", color: "var(--text-1)" }}>
          {event.filename || "file"}
        </span>
        <span style={{ fontSize: 11, color: "var(--text-3)" }}>
          {formatSize(event.size || 0)} · {event.mode || "created"}
        </span>
        <Download size={12} className="ml-auto" style={{ color: "var(--accent, #6366f1)" }} />
      </div>
      {preview !== null && (
        <pre style={{
          fontSize: 12, lineHeight: 1.5, margin: "4px 0 0 0", padding: 12,
          background: "var(--surface-0)", borderRadius: 8,
          border: "1px solid var(--border-0)", maxHeight: 300, overflow: "auto",
          fontFamily: "'Geist Mono', monospace", color: "var(--text-1)", whiteSpace: "pre-wrap",
        }}>{preview}</pre>
      )}
    </div>
  );
}

/** Error event */
function ErrorLine({ event, isExpanded, onToggle }: {
  event: AppEvent;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="mb-2">
      <div
        className="flex items-center gap-2 py-1.5 px-3 rounded-lg cursor-pointer transition-all hover:bg-[var(--fail-dim)]"
        onClick={onToggle}
      >
        <AlertCircle size={12} style={{ color: "var(--fail)", flexShrink: 0 }} />
        <span className="truncate" style={{ fontSize: 12, color: "var(--fail)" }}>
          {event.message || event.error || "Error"}
        </span>
        <span className="ml-auto shrink-0" style={{ fontSize: 10, color: "var(--text-3)" }}>{formatTs(event.ts)}</span>
      </div>
      {isExpanded && (
        <div style={{ padding: "4px 0 4px 28px", animation: "expandIn 0.2s ease-out" }}>
          <pre style={{
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--fail)",
            fontFamily: "'Geist Mono', monospace",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            margin: 0,
            padding: 12,
            background: "var(--fail-dim)",
            borderRadius: 8,
            maxHeight: 300,
            overflow: "auto",
          }}>
            {event.message || event.error || event.traceback || "Unknown error"}
          </pre>
        </div>
      )}
    </div>
  );
}

/** Build complete event */
function BuildLine({ event, isExpanded, onToggle, sessionId, codeFiles }: {
  event: AppEvent;
  isExpanded: boolean;
  onToggle: () => void;
  sessionId: string;
  codeFiles: string[];
}) {
  const file = event.file || (codeFiles.length > 0 ? codeFiles[0] : null);

  return (
    <div className="mb-2">
      <div
        className="flex items-center gap-2 py-1.5 px-3 rounded-lg cursor-pointer transition-all hover:bg-[var(--pass-dim)]"
        onClick={onToggle}
      >
        <Package size={12} style={{ color: "var(--pass)", flexShrink: 0 }} />
        <span style={{ fontSize: 12, color: "var(--pass)" }}>
          Build complete{event.files ? ` (${event.files} files)` : ""}
        </span>
        {event.tagline && (
          <span style={{ fontSize: 11, color: "var(--text-2)", fontStyle: "italic", marginLeft: 8 }}>
            {event.tagline}
          </span>
        )}
        <span className="ml-auto shrink-0" style={{ fontSize: 10, color: "var(--text-3)" }}>{formatTs(event.ts)}</span>
      </div>
      {isExpanded && file && (
        <div style={{ padding: "8px 0 4px 28px", animation: "expandIn 0.2s ease-out" }}>
          {(() => {
            const previewUrl = `http://${API_HOST}/preview/${sessionId.slice(0, 16)}/${file}`;
            const isHtml = /\.(html?|svg)$/i.test(file);
            return (
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--text-2)", fontWeight: 500 }}>{file}</span>
                  <a href={previewUrl} target="_blank" rel="noopener"
                    style={{ fontSize: 11, color: "var(--accent)", textDecoration: "none", padding: "2px 8px", borderRadius: 4, background: "rgba(167,139,250,0.08)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <ExternalLink size={10} /> Open
                  </a>
                </div>
                {isHtml ? (
                  <iframe src={previewUrl} style={{ width: "100%", height: 320, border: "1px solid var(--border-0)", borderRadius: 8, background: "#fff" }} sandbox="allow-scripts allow-same-origin" />
                ) : (
                  <CodeBlock fileUrl={previewUrl} />
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

/** Thinking indicator */
function ThinkingIndicator({ activeEpisode, elapsed, intentStages }: {
  activeEpisode?: ActivityFeedProps["activeEpisode"];
  elapsed?: number;
  intentStages?: string[];
} = {}) {
  const isRecalling = !!activeEpisode;
  const hasStages = intentStages && intentStages.length > 0;

  return (
    <div className="mb-4 animate-fade-in">
      <div className="ai-reply">
        <div className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center" style={{
          background: isRecalling ? "rgba(34,211,238,0.15)" : "var(--accent-dim)",
          marginTop: 2,
          boxShadow: isRecalling ? "0 0 12px rgba(34,211,238,0.2)" : "none",
          transition: "all 0.3s",
        }}>
          <span style={{ fontSize: 11, color: isRecalling ? "#22d3ee" : "var(--accent)", fontWeight: 600 }}>E</span>
        </div>
        <div className="py-1" style={{ minWidth: 0 }}>
          {isRecalling && !hasStages ? (
            <div className="flex items-center gap-2">
              <span style={{ fontSize: 12, color: "#22d3ee", fontWeight: 500 }}>
                经验匹配 · 加速执行中
              </span>
              {elapsed && elapsed > 1 && (
                <span style={{ fontSize: 11, color: "var(--text-3)" }}>{elapsed}s</span>
              )}
            </div>
          ) : hasStages ? (
            <div className="flex flex-col gap-0.5">
              {intentStages!.map((stage, i) => (
                <span
                  key={i}
                  className="animate-fade-in"
                  style={{
                    fontSize: 11,
                    fontFamily: "'Geist Mono', monospace",
                    color: i === intentStages!.length - 1 ? "var(--text-2)" : "var(--text-3)",
                    opacity: i === intentStages!.length - 1 ? 0.9 : 0.5,
                    animationDelay: `${i * 100}ms`,
                    animationFillMode: "both",
                  }}
                >
                  {stage}{i === intentStages!.length - 1 && <span className="animate-pulse"> _</span>}
                </span>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <div className="thinking-dots">
                <span />
                <span />
                <span />
              </div>
              {elapsed && elapsed > 2 && (
                <span style={{ fontSize: 11, color: "var(--text-3)" }}>{elapsed}s</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Rich card — renders structured AI responses as dashboard-style widgets */
function RichCard({ content, hint, title: propsTitle, pairs: propsPairs }: {
  content: string; hint: string;
  title?: string; pairs?: { key: string; value: string }[];
}) {
  let pairs = propsPairs || [];
  if (!propsPairs) {
    const lines = content.split("\n").filter(l => l.trim());
    for (const line of lines) {
      const match = line.match(/^[-•*]\s*\*?\*?(.+?)\*?\*?\s*[：:]\s*(.+)/) ||
                    line.match(/^(.+?)[：:]\s+(.+)/);
      if (match) {
        pairs.push({ key: match[1].replace(/\*+/g, "").trim(), value: match[2].trim() });
      }
    }
  }

  const title = propsTitle || (hint === "system_info" ? "System Report" : hint === "git_stats" ? "Git Report" : "Report");
  const iconColor = hint === "system_info" ? "#22d3ee" : hint === "git_stats" ? "#34d399" : "var(--accent)";

  return (
    <div className="rounded-xl overflow-hidden animate-fade-in" style={{
      background: "linear-gradient(145deg, var(--surface-1) 0%, var(--surface-0) 100%)",
      border: "1px solid var(--border-1)",
      boxShadow: "0 8px 32px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)",
    }}>
      <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: "1px solid var(--border-0)" }}>
        <span style={{ width: 8, height: 8, borderRadius: "50%", background: iconColor, boxShadow: `0 0 8px ${iconColor}40` }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-0)", letterSpacing: "0.02em" }}>{title}</span>
        <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-3)", fontFamily: "'Geist Mono', monospace" }}>
          {pairs.length} fields
        </span>
      </div>
      <div className="px-4 py-3 grid gap-1.5" style={{ gridTemplateColumns: pairs.length > 4 ? "1fr 1fr" : "1fr" }}>
        {pairs.length > 0 ? pairs.map((p, i) => (
          <div key={i} className="flex items-baseline gap-2 py-1 px-2 rounded-md" style={{ background: i % 2 === 0 ? "transparent" : "rgba(255,255,255,0.02)" }}>
            <span style={{ fontSize: 11, color: "var(--text-3)", minWidth: 70, flexShrink: 0, fontWeight: 500 }}>{p.key}</span>
            <span style={{ fontSize: 13, color: "var(--text-0)", fontFamily: "'Geist Mono', monospace" }}>{p.value}</span>
          </div>
        )) : (
          <div className="md" style={{ fontSize: 13 }} dangerouslySetInnerHTML={{ __html: marked.parse(content) as string }} />
        )}
      </div>
    </div>
  );
}

/** Skeleton preview — instant structured card from episode memory */
function SkeletonPreview({ skeleton }: { skeleton: { actions: { type: string; params: string }[]; outputSample: string } }) {
  return (
    <div className="mb-3 animate-fade-in" style={{ padding: "0 12px" }}>
      {skeleton.actions.map((action, i) => (
        <div key={i} className="mb-2 rounded-lg overflow-hidden"
          style={{ border: "1px solid rgba(34,211,238,0.15)", background: "var(--surface-0)" }}>
          <div className="flex items-center gap-2 px-3 py-1.5"
            style={{ background: "var(--surface-1)", borderBottom: "1px solid var(--border-0)" }}>
            <Terminal size={12} style={{ color: "#22d3ee" }} />
            <span style={{ fontSize: 11, color: "var(--text-2)", fontFamily: "'Geist Mono', monospace" }}>
              {action.params.length > 50 ? action.params.slice(0, 47) + "..." : action.params}
            </span>
          </div>
          <div className="px-3 py-2">
            <div className="skeleton-shimmer" style={{ height: 10, width: "65%", borderRadius: 3, marginBottom: 4 }} />
            <div className="skeleton-shimmer" style={{ height: 10, width: "40%", borderRadius: 3 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Action result card — terminal-style output block */
function ActionResultCard({ event, isExpanded, onToggle }: {
  event: AppEvent;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const output = event.output || "";
  const lines = output.split("\n");
  const preview = lines.slice(0, 3).join("\n");
  const isLong = lines.length > 3;

  return (
    <div className="mb-3">
      <div
        className="rounded-lg cursor-pointer overflow-hidden"
        style={{ border: "1px solid var(--border-1)", background: "var(--surface-0)" }}
        onClick={onToggle}
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-3 py-1.5" style={{ background: "var(--surface-1)", borderBottom: "1px solid var(--border-0)" }}>
          <Check size={11} style={{ color: event.success ? "var(--pass)" : "var(--fail)" }} />
          <span style={{ fontSize: 11, color: "var(--text-2)", fontFamily: "'Geist Mono', monospace" }}>
            {event.action_type || "output"}
          </span>
          {isLong && (
            <span style={{ fontSize: 10, color: "var(--text-3)", marginLeft: "auto" }}>
              {isExpanded ? "▲" : `${lines.length} lines ▼`}
            </span>
          )}
        </div>
        {/* Content */}
        <pre style={{
          fontSize: 11,
          lineHeight: 1.4,
          color: "var(--text-2)",
          fontFamily: "'Geist Mono', monospace",
          margin: 0,
          padding: "8px 12px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          maxHeight: isExpanded ? 400 : 72,
          overflow: "auto",
        }}>
          {isExpanded ? output : preview}{!isExpanded && isLong ? "\n..." : ""}
        </pre>
      </div>
    </div>
  );
}
function ActionGroup({ events, isExpanded, onToggle }: {
  events: AppEvent[];
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const names = events.map(e => e.name || e.action_type || "action");
  const uniqueNames = [...new Set(names)];
  const summary = uniqueNames.length <= 3
    ? uniqueNames.join(", ")
    : `${uniqueNames.slice(0, 2).join(", ")} +${uniqueNames.length - 2}`;

  return (
    <div className="mb-2">
      <div
        className="flex items-center gap-2 py-1.5 px-3 rounded-lg cursor-pointer transition-all hover:bg-[var(--surface-1)]"
        onClick={onToggle}
        style={{ background: isExpanded ? "var(--surface-1)" : "transparent" }}
      >
        <Check size={12} style={{ color: "var(--pass)", flexShrink: 0 }} />
        <span style={{ fontSize: 12, color: "var(--text-2)" }}>
          {events.length} actions
        </span>
        <span className="truncate" style={{ fontSize: 11, color: "var(--text-3)" }}>
          {summary}
        </span>
        {isExpanded
          ? <ChevronUp size={12} className="ml-auto shrink-0" style={{ color: "var(--text-3)" }} />
          : <ChevronDown size={12} className="ml-auto shrink-0" style={{ color: "var(--text-3)" }} />
        }
      </div>
      {isExpanded && (
        <div style={{ paddingLeft: 28, paddingTop: 4 }}>
          {events.map((e, j) => (
            <div key={j} className="flex items-center gap-2 py-0.5" style={{ fontSize: 11, color: "var(--text-3)" }}>
              <span style={{ color: e.success !== false ? "var(--pass)" : "var(--fail)" }}>
                {e.success !== false ? "✓" : "✗"}
              </span>
              <span style={{ color: "var(--text-2)", flexShrink: 0 }}>{e.name || e.action_type || "action"}</span>
              <span className="truncate">
                {(e.summary || e.command || e.label || "done").slice(0, 50)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Zero-state welcome card — clean greeting + action suggestions */
function WelcomeCard({ event, onSuggestionClick }: { event: AppEvent; onSuggestionClick?: (text: string) => void }) {
  const dirName = event.project_name || (event.cwd || ".").split("/").pop() || "项目";

  return (
    <div className="mb-4 flex flex-col items-center justify-center" style={{ paddingTop: 80 }}>
      <div style={{ fontSize: 28, fontWeight: 700, color: "var(--text-1)", marginBottom: 8 }}>
        Educe
      </div>
      <div style={{ fontSize: 13, color: "var(--text-3)", marginBottom: 24 }}>
        当前项目：{dirName}/
        {event.has_git ? " · git" : ""}
        {event.has_package ? " · package" : ""}
      </div>
      {event.suggestions && event.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-2 justify-center">
          {event.suggestions.map((s: string, i: number) => (
            <button
              key={i}
              onClick={() => onSuggestionClick?.(s)}
              className="cursor-pointer transition-all hover:brightness-110"
              style={{ fontSize: 13, color: "var(--accent)", background: "var(--accent-dim)", border: "none", padding: "6px 14px", borderRadius: 16 }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Memory conflict card — shows conflicting entries for user resolution */
function ConflictCard({ event }: { event: AppEvent }) {
  const [resolved, setResolved] = useState(false);
  const newEntry = event.new_entry || {};
  const conflicts = event.conflicts || [];

  async function resolve(winnerId: string, loserIds: string[]) {
    try {
      await fetch(`http://${API_HOST}/api/memory/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ winner_id: winnerId, loser_ids: loserIds }),
      });
      setResolved(true);
    } catch {}
  }

  if (resolved) {
    return (
      <div className="mb-3 px-3 py-2 rounded-lg" style={{ background: "var(--pass-dim)", fontSize: 12, color: "var(--pass)" }}>
        ✓ Memory conflict resolved
      </div>
    );
  }

  return (
    <div className="mb-3 rounded-lg overflow-hidden" style={{ border: "1px solid var(--warning, orange)", background: "var(--surface-1)" }}>
      <div className="px-3 py-2 flex items-center gap-2" style={{ background: "rgba(255,165,0,0.08)", borderBottom: "1px solid var(--border-0)" }}>
        <AlertCircle size={12} style={{ color: "orange" }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-1)" }}>Memory Conflict</span>
      </div>
      <div style={{ padding: "8px 12px", fontSize: 12 }}>
        <div style={{ marginBottom: 8 }}>
          <span style={{ color: "var(--text-3)" }}>New:</span>{" "}
          <span style={{ color: "var(--text-1)" }}>{newEntry.content}</span>
        </div>
        {conflicts.map((c: any, i: number) => (
          <div key={i} style={{ marginBottom: 8 }}>
            <span style={{ color: "var(--text-3)" }}>Existing ({c.born || "?"}):</span>{" "}
            <span style={{ color: "var(--text-1)" }}>{c.content}</span>
          </div>
        ))}
        <div className="flex gap-2 mt-2">
          <button
            onClick={() => resolve(newEntry.id, conflicts.map((c: any) => c.id))}
            className="px-3 py-1 rounded text-xs cursor-pointer"
            style={{ background: "var(--accent-dim)", color: "var(--accent)", border: "none" }}
          >
            Keep New
          </button>
          {conflicts.map((c: any) => (
            <button
              key={c.id}
              onClick={() => resolve(c.id, [newEntry.id])}
              className="px-3 py-1 rounded text-xs cursor-pointer"
              style={{ background: "var(--surface-2)", color: "var(--text-2)", border: "none" }}
            >
              Keep Existing
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * ActivityFeed - Chat-style event stream.
 * Actions/transcripts are grouped into collapsible cards.
 * Only user messages and AI replies are first-class items.
 */
export function ActivityFeed({
  events,
  expandedEventIdx,
  onEventClick,
  toolStreams,
  isThinking,
  isBuilding,
  streamCode,
  onCancelTool,
  sessionId,
  codeFiles,
  activeEpisode,
  lastSavings,
  thinkingElapsed,
  dejaVu,
  adaptationLog,
  intentStages,
  serendipityInsight,
  unfoldPlan,
  onUnfoldExecute,
  onSendMessage,
}: ActivityFeedProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const [actionGroupExpanded, setActionGroupExpanded] = useState<Record<number, boolean>>({});
  const [welcomeVisible, setWelcomeVisible] = useState(true);
  const [welcomeLeaving, setWelcomeLeaving] = useState(false);

  // Graceful welcome → conversation transition
  // Only exit welcome when user actually interacts (not on ambient events like zero_state)
  const hasUserActivity = events.some(e => e.type === "user_input") || isThinking;
  useEffect(() => {
    if (hasUserActivity && welcomeVisible && !welcomeLeaving) {
      setWelcomeLeaving(true);
      setTimeout(() => setWelcomeVisible(false), 400);
    }
  }, [hasUserActivity, welcomeVisible, welcomeLeaving]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events.length, Object.keys(toolStreams).length]);

  const activeStreams = Object.values(toolStreams).filter(ts => ts.status === "running");

  // Group consecutive action_detail and transcript events
  // Also treat internal pipeline messages as action signals (not user-facing replies)
  const isActionSignal = (e: AppEvent) =>
    e.type === "action_detail" ||
    e.type === "action_result" ||
    (e.type === "transcript" && /^[✅❌✓✗]/.test((e.content || "").trim())) ||
    (e.type === "transcript" && /^(步骤|计划执行|📋|任务类型|开始生成|写入\s|验证通过|构建完成|应用已有知识|Building|Generating)/i.test((e.content || "").trim())) ||
    (e.type === "ai_reply" && e.content && /^✓?\s*\w+$/.test(e.content.trim()) && e.content.length < 30) ||
    (e.type === "ai_reply" && e.content && /^步骤\s*\d+\/\d+/.test(e.content.trim())) ||
    (e.type === "ai_reply" && e.content && /^(任务类型|开始生成|验证通过|构建完成)/i.test(e.content.trim()));

  const renderItems: { type: "event" | "action_group"; events: AppEvent[]; startIdx: number }[] = [];
  let i = 0;
  while (i < events.length) {
    const event = events[i];
    if (isActionSignal(event)) {
      const group: AppEvent[] = [];
      let j = i;
      while (j < events.length && isActionSignal(events[j])) {
        if (events[j].type === "action_detail") group.push(events[j]);
        j++;
      }
      if (group.length >= 2) {
        renderItems.push({ type: "action_group", events: group, startIdx: i });
        i = j;
        continue;
      } else if ((event.type === "transcript" && isActionSignal(event)) || (event.type === "ai_reply" && isActionSignal(event))) {
        // Skip single action-signal transcript or ai_reply
        i++;
        continue;
      }
    }
    if (event.type === "transcript" && isActionSignal(event)) {
      i++;
      continue;
    }
    // Skip action-signal ai_replies that didn't get grouped
    if (event.type === "ai_reply" && isActionSignal(event)) {
      i++;
      continue;
    }
    renderItems.push({ type: "event", events: [event], startIdx: i });
    i++;
  }

  return (
    <div className="flex-1 overflow-y-auto" style={{ background: "var(--bg)" }}>
      <div style={{ maxWidth: 960, margin: "0 auto", padding: "32px 40px 16px" }}>
        {welcomeVisible && (
          <div className={welcomeLeaving ? "welcome-exit" : ""}>
            <WelcomeState ambientProject={
              (() => {
                const zs = events.find(e => e.type === "zero_state");
                return zs ? { name: zs.project_name || (zs.cwd || "").split("/").pop() || "", hasGit: zs.has_git } : undefined;
              })()
            } />
          </div>
        )}
        {renderItems.map((item) => {
          if (item.type === "action_group") {
            return (
              <ActionGroup
                key={`ag-${item.startIdx}`}
                events={item.events}
                isExpanded={!!actionGroupExpanded[item.startIdx]}
                onToggle={() => setActionGroupExpanded(prev => ({ ...prev, [item.startIdx]: !prev[item.startIdx] }))}
              />
            );
          }

          const event = item.events[0];
          const idx = item.startIdx;
          const expanded = expandedEventIdx === idx;
          const toggle = () => onEventClick(event, idx);

          switch (event.type) {
            case "user_input":
              return <UserBubble key={idx} event={event} />;
            case "ai_reply":
              return <AiReplyBubble key={idx} event={event} isExpanded={expanded} onToggle={toggle} />;
            case "ai_reply_streaming":
              return (
                <div key={idx} className="mb-4 animate-fade-in">
                  <div className="ai-reply">
                    <div className="w-6 h-6 rounded-full shrink-0 flex items-center justify-center" style={{ background: "var(--accent-dim)", marginTop: 2 }}>
                      <span style={{ fontSize: 11, color: "var(--accent)", fontWeight: 600 }}>E</span>
                    </div>
                    <div className="ai-reply-content" style={{ flex: 1, minWidth: 0 }}>
                      <div className="md" dangerouslySetInnerHTML={{ __html: marked.parse(event.content || "") as string }} />
                      <StreamCursor />
                    </div>
                  </div>
                </div>
              );
            case "action_detail":
              // Single action (not grouped)
              return <ActionLine key={idx} event={event} isExpanded={expanded} onToggle={toggle} />;
            case "artifact_produced":
              return <ArtifactCard key={idx} event={event} />;
            case "action_result":
              return <ActionResultCard key={idx} event={event} isExpanded={expanded} onToggle={toggle} />;
            case "error":
              return <ErrorLine key={idx} event={event} isExpanded={expanded} onToggle={toggle} />;
            case "build_complete":
              return <BuildLine key={idx} event={event} isExpanded={expanded} onToggle={toggle} sessionId={sessionId} codeFiles={codeFiles} />;
            case "memory_conflict":
              return <ConflictCard key={idx} event={event} />;
            case "zero_state":
              // Suppress when orbs welcome is visible or when there's already user activity
              if (welcomeVisible || events.some(e => e.type === "user_input")) return null;
              return <WelcomeCard key={idx} event={event} />;
            case "action_confirm_request":
              return (
                <div key={idx} className="mb-2 px-4 py-2 rounded-lg flex items-center gap-2" style={{ background: "var(--surface-1)", border: "1px solid var(--border-1)", fontSize: 12 }}>
                  <span style={{ color: "var(--warning, #f59e0b)", fontWeight: 500 }}>⏸ Confirm</span>
                  <span style={{ color: "var(--text-2)" }}>{(event.actions || []).map((a: any) => a.display || `${a.type} ${(a.params || "").slice(0, 40)}`).join("; ")}</span>
                </div>
              );
            case "user_confirm":
              return (
                <div key={idx} className="mb-2 px-4 py-1.5 rounded-lg" style={{ fontSize: 11, color: "var(--text-3)" }}>
                  ✓ {event.decision === "confirm" ? "已确认执行" : "已跳过"}
                </div>
              );
            case "transcript": {
              const tc = (event.content || "").trim();
              // Filter out internal pipeline noise — these are not user-facing replies
              const isInternalNoise =
                /^(任务类型|开始生成|写入\s|验证通过|构建完成|Building|Generating|Verifying|Task type|应用已有知识)/i.test(tc) ||
                /^(✅|❌|✓|✗)\s*(shell|read|write|build)/i.test(tc) ||
                tc.length < 5;
              if (isInternalNoise) {
                // Render as a quiet action-like line, not a full AI bubble
                return (
                  <div key={idx} className="mb-1 px-3 py-0.5" style={{ fontSize: 11, color: "var(--text-3)", fontFamily: "'Geist Mono', monospace" }}>
                    {tc.length > 60 ? tc.slice(0, 57) + "..." : tc}
                  </div>
                );
              }
              return <AiReplyBubble key={idx} event={{...event, content: tc}} isExpanded={expanded} onToggle={toggle} />;
            }
            default:
              return null;
          }
        })}

        {/* Active tool streams */}
        {activeStreams.map(ts => (
          <div key={ts.id} className="mb-2">
            <ToolStreamCard toolStream={ts} onCancel={onCancelTool} />
          </div>
        ))}

        {/* ═══ Signal Layer — silence-first: only speak when truly worth it ═══ */}
        {(() => {
          // Signal priority arbiter with SILENCE DISCIPLINE
          // Core principle: every signal must pass a "worth interrupting?" check
          const hasBlocking = !!unfoldPlan;

          // DejaVu: only show for EXACT matches with high confidence (>= 0.7) AND seen 2+ times
          // A single low-confidence match is not worth the user's attention
          const dejaVuWorthShowing = dejaVu && isThinking && activeStreams.length === 0
            && dejaVu.confidence === "exact" && dejaVu.timesSeen >= 2;

          // Insight: already gated by confidence >= 0.75 in backend; front-end adds no extra noise
          const insightWorthShowing = serendipityInsight && !isThinking;

          // Savings: only show when savings are meaningful (saved >= 3 steps)
          const savingsWorthShowing = lastSavings && lastSavings.episodeUsed
            && (lastSavings.episodeBaseline - lastSavings.rounds) >= 3;

          // Adaptation: only show staleness events (environment changed) — normal crystallization is silent
          const adaptationWorthShowing = adaptationLog && !isThinking && adaptationLog.staleEscaped;

          return (
            <>
              {/* Blocking: Unfold Plan (always — it's the user's request being served) */}
              {unfoldPlan && (
                <UnfoldPlan
                  interpretation={unfoldPlan.interpretation}
                  steps={unfoldPlan.steps as PlanStep[]}
                  planStatus={unfoldPlan.planStatus as any}
                  onExecute={onUnfoldExecute}
                />
              )}

              {/* Notification: max 1, only when genuinely worth it */}
              {!hasBlocking && dejaVuWorthShowing && (
                dejaVu!.skeleton
                  ? <SkeletonPreview skeleton={dejaVu!.skeleton!} />
                  : <DejaVuBanner
                      similarity={dejaVu!.similarity}
                      bestActions={dejaVu!.bestActions}
                      timesSeen={dejaVu!.timesSeen}
                      confidence={dejaVu!.confidence as "exact" | "similar" | "related"}
                      approach={dejaVu!.approach}
                      lastSeenAgo={dejaVu!.lastSeenAgo}
                    />
              )}
              {!hasBlocking && !dejaVuWorthShowing && insightWorthShowing && (
                <InsightPill
                  insight={serendipityInsight!.insight}
                  offer={serendipityInsight!.offer}
                  severity={serendipityInsight!.severity}
                  onAcceptOffer={(offer) => onSendMessage?.(offer)}
                  onDismiss={() => {}}
                />
              )}

              {/* Ambient: whisper-quiet, only when remarkable */}
              {!hasBlocking && !dejaVuWorthShowing && !insightWorthShowing && (
                <>
                  {savingsWorthShowing && (
                    <div className="mb-2 animate-fade-in" style={{ padding: "0 12px" }}>
                      <div className="flex items-center gap-2 px-3 py-1.5 rounded-md" style={{
                        background: "rgba(52,211,153,0.04)",
                        fontSize: 11, color: "#34d399",
                      }}>
                        <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#34d399", opacity: 0.6, flexShrink: 0 }} />
                        {lastSavings!.rounds}步完成 · 省了{Math.max(0, lastSavings!.episodeBaseline - lastSavings!.rounds)}步
                      </div>
                    </div>
                  )}
                  {adaptationWorthShowing && (
                    <div className="mb-2 animate-fade-in" style={{ padding: "0 12px" }}>
                      <div className="flex items-center gap-2 px-3 py-1.5 rounded-md" style={{
                        fontSize: 11, color: "var(--fail)",
                        background: "var(--fail-dim)",
                      }}>
                        <span style={{ width: 4, height: 4, borderRadius: "50%", background: "var(--fail)", flexShrink: 0 }} />
                        环境变化 · {adaptationLog!.narrative}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          );
        })()}

        {/* Build Progress — replaces internal noise during code generation */}
        {isBuilding && (
          <BuildProgress
            active={true}
            code={streamCode}
            fileName={codeFiles[0]?.split("/").pop()}
            sessionId={sessionId}
          />
        )}
        {!isBuilding && codeFiles.length > 0 && events.some(e => e.type === "build_complete") && (
          <BuildProgress
            active={false}
            code={streamCode}
            fileName={codeFiles[0]?.split("/").pop()}
            sessionId={sessionId}
            onOpenResult={() => {
              const file = codeFiles[0];
              if (file) window.open(`http://${window.location.hostname}:7860/preview/${sessionId.slice(0,16)}/index.html`, '_blank');
            }}
          />
        )}

        {/* Thinking (when no streaming event, and not building) */}
        {isThinking && !isBuilding && !events.some(e => e.type === "ai_reply_streaming") && (
          <ThinkingIndicator activeEpisode={activeEpisode} elapsed={thinkingElapsed} intentStages={intentStages} />
        )}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
