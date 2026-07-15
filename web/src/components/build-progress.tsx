"use client";

import { useEffect, useRef, useState } from "react";

interface BuildProgressProps {
  active: boolean;
  code?: string;
  fileName?: string;
  sessionId?: string;
  onOpenResult?: () => void;
}

function isHtmlCode(code: string): boolean {
  const head = code.slice(0, 200).toLowerCase();
  return head.includes("<!doctype") || head.includes("<html") || head.includes("<head");
}

function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

export function BuildProgress({ active, code = "", fileName, sessionId, onOpenResult }: BuildProgressProps) {
  const codeRef = useRef<HTMLPreElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Auto-scroll code view
  useEffect(() => {
    if (codeRef.current && active) {
      codeRef.current.scrollTop = codeRef.current.scrollHeight;
    }
  }, [code, active]);

  // Live preview: update iframe srcdoc when code is HTML (debounced)
  const debouncedCode = useDebounced(code, 600);
  const showLivePreview = active && isHtmlCode(code) && code.length > 200;

  // ═══ Done state: auto-preview iframe ═══
  if (!active && fileName) {
    const previewUrl = sessionId
      ? `http://${typeof window !== "undefined" ? window.location.hostname : "localhost"}:7860/preview/${sessionId.slice(0, 16)}/index.html`
      : null;

    return (
      <div className="mb-4 animate-fade-in" style={{ padding: "0 12px" }}>
        <div className="build-done-card">
          <div className="build-done-header">
            <span className="build-done-check">✓</span>
            <span className="build-done-filename">{fileName}</span>
            <button className="build-done-open" onClick={onOpenResult} title="在新标签打开">
              ↗
            </button>
          </div>
          {previewUrl && (
            <div className="build-preview-container">
              <iframe
                src={previewUrl}
                className="build-preview-iframe"
                sandbox="allow-scripts allow-same-origin"
                title="Preview"
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  // Not active and no fileName — nothing to show
  if (!active) return null;

  // ═══ Active state: live build ═══
  const lineCount = code.split("\n").length;
  const sizeKB = (code.length / 1024).toFixed(1);
  const progress = Math.min(100, (code.length / 14000) * 100);

  return (
    <div className="mb-4 animate-fade-in" style={{ padding: "0 12px" }}>
      <div className="build-stream-card">
        {/* Progress bar */}
        <div className="build-stream-bar">
          <div className="build-stream-bar-fill" style={{ width: `${progress}%` }} />
        </div>

        {/* Header */}
        <div className="build-stream-header">
          <span className="build-stream-indicator" />
          <span className="build-stream-label">
            {code.length === 0 ? "正在构思..." : `生成中 · ${lineCount} 行 · ${sizeKB}KB`}
          </span>
          {fileName && <span className="build-stream-file">{fileName}</span>}
        </div>

        {/* Split: live preview + code ticker */}
        {showLivePreview ? (
          <div className="build-split-view">
            <div className="build-live-preview">
              <iframe
                ref={iframeRef}
                srcDoc={debouncedCode}
                className="build-live-iframe"
                sandbox="allow-scripts"
                title="Live preview"
              />
            </div>
            <pre ref={codeRef} className="build-stream-code build-code-mini">
              <code>{code.slice(-800)}</code>
              <span className="build-stream-cursor">|</span>
            </pre>
          </div>
        ) : code.length > 0 ? (
          <pre ref={codeRef} className="build-stream-code">
            <code>{code.slice(-3000)}</code>
            <span className="build-stream-cursor">|</span>
          </pre>
        ) : null}
      </div>
    </div>
  );
}

