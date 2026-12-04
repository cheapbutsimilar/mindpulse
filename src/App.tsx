import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { GraphCanvas, type GraphCanvasHandle } from "./components/GraphCanvas";
import { ChevronIcon, FitIcon, PauseIcon, PlayIcon, RestartIcon, SearchIcon } from "./components/Icons";
import { NodeDetail } from "./components/NodeDetail";
import { TranscriptPanel } from "./components/TranscriptPanel";
import { KIND_CSS_VAR, KIND_LABEL } from "./render/theme";
import { formatClock, initialState, neighbours, searchNodes, sessionReducer } from "./state/session";
import { type Transport, type TransportHandlers, createTransport } from "./transport";
import type { NodeKind, SessionStatus, SourceInfo } from "./types";

const STATUS_TEXT: Record<SessionStatus, string> = {
  idle: "준비 중",
  running: "진행 중",
  paused: "일시정지됨",
  ended: "회의 끝",
};

const KIND_ORDER: NodeKind[] = ["Topic", "Decision", "Action", "Question", "Risk"];

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setMatches(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

export function App() {
  const [session, dispatch] = useReducer(sessionReducer, initialState);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<ReadonlySet<number>>(new Set());
  const [scrollTo, setScrollTo] = useState<{ chunkId: number; token: number } | null>(null);
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [transportKind, setTransportKind] = useState<Transport["kind"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const transportRef = useRef<Transport | null>(null);
  const canvasRef = useRef<GraphCanvasHandle | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const handlers = useMemo<TransportHandlers>(
    () => ({
      onFrame: (frame) => dispatch({ type: "frame", frame }),
      onStatus: (status) => dispatch({ type: "status", status }),
      onReset: () => {
        dispatch({ type: "reset" });
        setSelectedId(null);
        setPinned(new Set());
        setScrollTo(null);
      },
    }),
    [],
  );

  useEffect(() => {
    const transport = createTransport();
    transportRef.current = transport;
    setTransportKind(transport.kind);
    transport
      .start(handlers)
      .then(() => transport.sources())
      .then(setSources)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      transport.dispose();
      transportRef.current = null;
    };
  }, [handlers]);

  const togglePause = useCallback(() => {
    const transport = transportRef.current;
    if (!transport) return;
    if (session.status === "running") void transport.pause().then(() => dispatch({ type: "status", status: "paused" }));
    else if (session.status === "paused")
      void transport.resume().then(() => dispatch({ type: "status", status: "running" }));
  }, [session.status]);

  const restart = useCallback(() => {
    void transportRef.current?.start(handlers);
  }, [handlers]);

  // Global shortcuts: "/" focuses search, Space toggles pause.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === " " && !typing && target?.tagName !== "BUTTON") {
        event.preventDefault();
        togglePause();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePause]);

  // The selected node can be merged away or pruned while it is open.
  const selected = selectedId === null ? undefined : session.nodes[selectedId];
  useEffect(() => {
    if (selectedId === null || selected) return;
    const merged = session.effects.find((e) => e.type === "merge" && e.absorbed === selectedId);
    setSelectedId(merged?.type === "merge" ? merged.into : null);
  }, [selectedId, selected, session.effects]);

  const select = useCallback(
    (id: number | null) => {
      setSelectedId(id);
      const first = id === null ? undefined : session.nodes[id]?.transcript_refs[0];
      if (first !== undefined) {
        setScrollTo((prev) => ({ chunkId: first, token: (prev?.token ?? 0) + 1 }));
        setSheetOpen(true);
      }
    },
    [session.nodes],
  );

  const showChunk = useCallback((chunkId: number) => {
    setScrollTo((prev) => ({ chunkId, token: (prev?.token ?? 0) + 1 }));
    setSheetOpen(true);
  }, []);

  const onPinChange = useCallback((id: number, isPinned: boolean) => {
    setPinned((prev) => {
      const next = new Set(prev);
      if (isPinned) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const related = useMemo(
    () => (selectedId === null ? null : neighbours(session.edges, selectedId)),
    [session.edges, selectedId],
  );
  const searchHits = useMemo(
    () => (query.trim() ? searchNodes(session.nodes, query) : null),
    [session.nodes, query],
  );
  const highlighted = useMemo(() => new Set(selected?.transcript_refs ?? []), [selected]);

  const nodeCount = Object.keys(session.nodes).length;
  const canToggle = session.status === "running" || session.status === "paused";
  const others = sources.filter((s) => s.id !== "simulated");

  return (
    <div className="app">
      <header className="toolbar">
        <h1 className="brand">MindPulse</h1>
        <p className="status" aria-live="polite">
          <span>{STATUS_TEXT[session.status]}</span>
          <time className="mono">{formatClock(session.elapsedMs)}</time>
        </p>

        <label className="search">
          <SearchIcon />
          <span className="visually-hidden">개념과 발화 검색</span>
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="검색"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
            }}
          />
          {searchHits && <span className="search-count">{searchHits.size}개</span>}
        </label>

        <div className="toolbar-actions">
          <button type="button" className="button" disabled={!canToggle} onClick={togglePause}>
            {session.status === "paused" ? <PlayIcon /> : <PauseIcon />}
            <span>{session.status === "paused" ? "재개" : "일시정지"}</span>
          </button>
          <button type="button" className="button button-primary" onClick={restart}>
            <RestartIcon />
            <span>처음부터 다시</span>
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className={sheetOpen ? "transcript transcript-open" : "transcript"} aria-label="트랜스크립트">
          <button
            type="button"
            className="sheet-handle"
            aria-expanded={sheetOpen}
            onClick={() => setSheetOpen((open) => !open)}
          >
            <ChevronIcon />
            <span>{sheetOpen ? "트랜스크립트 접기" : "트랜스크립트 펼치기"}</span>
          </button>
          <div className="transcript-head">
            <h2 className="panel-title">트랜스크립트</h2>
            <p className="source-line">
              {transportKind === "replay"
                ? "브라우저 미리보기: Rust 엔진이 내보낸 기록을 재생합니다."
                : "입력: 시뮬레이터(내장 회의)"}
            </p>
          </div>
          <TranscriptPanel
            chunks={session.chunks}
            highlighted={highlighted}
            highlightColor={selected ? KIND_CSS_VAR[selected.kind] : "var(--ink)"}
            scrollTo={scrollTo}
            query={query}
            reducedMotion={reducedMotion}
          />
          {others.length > 0 && (
            <details className="sources">
              <summary>다른 입력 소스</summary>
              <ul>
                {others.map((source) => (
                  <li key={source.id}>
                    <span className="source-name">{source.name}</span>
                    <span className="source-state">
                      {source.available ? "사용 가능 (이 버전에서는 전환 UI가 없습니다)" : `비활성: ${source.reason ?? ""}`}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        <section className="stage" aria-label="마인드맵">
          <GraphCanvas
            ref={canvasRef}
            session={session}
            selectedId={selectedId}
            related={related}
            searchHits={searchHits}
            reducedMotion={reducedMotion}
            onSelect={select}
            onPinChange={onPinChange}
          />
          {nodeCount === 0 && (
            <p className="stage-empty">{error ?? "회의가 시작되면 여기에 개념이 나타납니다."}</p>
          )}

          <ul className="legend" aria-label="범례">
            {KIND_ORDER.map((kind) => (
              <li key={kind}>
                <span className="kind-swatch" style={{ background: KIND_CSS_VAR[kind] }} aria-hidden="true" />
                {KIND_LABEL[kind]}
              </li>
            ))}
            <li>
              <span className="edge-sample edge-sample-contra" aria-hidden="true" />
              반대 의견
            </li>
          </ul>

          <button
            type="button"
            className="icon-button stage-fit"
            aria-label="화면에 맞추기"
            title="화면에 맞추기 (0)"
            onClick={() => canvasRef.current?.fit()}
          >
            <FitIcon />
          </button>

          {selected && (
            <NodeDetail
              node={selected}
              session={session}
              pinned={pinned.has(selected.id)}
              onClose={() => setSelectedId(null)}
              onTogglePin={() => {
                const now = canvasRef.current?.togglePin(selected.id) ?? false;
                onPinChange(selected.id, now);
              }}
              onSelect={select}
              onShowChunk={showChunk}
            />
          )}
        </section>
      </main>
    </div>
  );
}
