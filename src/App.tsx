import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { GraphCanvas, type GraphCanvasHandle } from "./components/GraphCanvas";
import {
  AutoThemeIcon,
  ChevronIcon,
  EdgeSample,
  FitIcon,
  KindBadge,
  MoonIcon,
  PanelIcon,
  PauseIcon,
  PlayIcon,
  RestartIcon,
  SearchIcon,
  SunIcon,
} from "./components/Icons";
import { NodeDetail } from "./components/NodeDetail";
import { TranscriptPanel } from "./components/TranscriptPanel";
import { chromeInsets, isNarrow } from "./layout/insets";
import { type LegendLevel, stepLegend } from "./layout/legend";
import {
  KIND_CSS_VAR,
  KIND_LABEL,
  THEME_LABEL,
  type ThemeChoice,
  applyTheme,
  nextTheme,
  readLayout,
  storedTheme,
} from "./render/theme";
import { formatClock, initialState, searchNodes, sessionReducer } from "./state/session";
import { type Transport, type TransportHandlers, createTransport } from "./transport";
import type { EdgeKind, GraphNode, NodeKind, SessionStatus, SourceInfo } from "./types";

const STATUS_TEXT: Record<SessionStatus, string> = {
  idle: "준비 중",
  running: "진행 중",
  paused: "일시정지됨",
  ended: "회의 끝",
};

const KIND_ORDER: NodeKind[] = ["Topic", "Decision", "Action", "Question", "Risk"];
const EDGE_LEGEND: [EdgeKind, string][] = [
  ["Supports", "뒷받침"],
  ["Relates", "관련"],
  ["Contradicts", "반대"],
];
const THEME_ICON: Record<ThemeChoice, () => React.JSX.Element> = {
  auto: AutoThemeIcon,
  light: SunIcon,
  dark: MoonIcon,
};
/** `--m-panel-out`: how long a closing panel stays mounted. */
const PANEL_OUT_MS = 180;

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

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

/**
 * Keeps the last value around for `exitMs` after it goes away, so that a
 * panel can play its closing animation before it unmounts.
 */
function usePresence<T>(value: T | undefined, exitMs: number): { shown: T | undefined; leaving: boolean } {
  const [last, setLast] = useState(value);
  const gone = value === undefined;
  if (!gone && value !== last) setLast(value);
  useEffect(() => {
    if (!gone) return;
    const timer = window.setTimeout(() => setLast(undefined), exitMs);
    return () => window.clearTimeout(timer);
  }, [gone, exitMs]);
  return { shown: gone ? last : value, leaving: gone && last !== undefined };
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
  const [theme, setTheme] = useState<ThemeChoice>(storedTheme);

  const transportRef = useRef<Transport | null>(null);
  const canvasRef = useRef<GraphCanvasHandle | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const width = useWindowWidth();
  const narrow = isNarrow(width);
  // A side panel on a wide window starts open; a bottom sheet starts collapsed.
  const [transcriptOpen, setTranscriptOpen] = useState(() => !isNarrow(window.innerWidth));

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

  const cycleTheme = useCallback(() => {
    const next = nextTheme(theme);
    // Before the state update, so the canvas reads the new tokens when it re-renders.
    applyTheme(next);
    setTheme(next);
  }, [theme]);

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
      if (first !== undefined) setScrollTo((prev) => ({ chunkId: first, token: (prev?.token ?? 0) + 1 }));
    },
    [session.nodes],
  );

  const showChunk = useCallback(
    (chunkId: number) => {
      setScrollTo((prev) => ({ chunkId, token: (prev?.token ?? 0) + 1 }));
      setTranscriptOpen(true);
      // On a phone the detail sheet covers the transcript: step out of it.
      if (narrow) setSelectedId(null);
    },
    [narrow],
  );

  const onPinChange = useCallback((id: number, isPinned: boolean) => {
    setPinned((prev) => {
      const next = new Set(prev);
      if (isPinned) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const searchHits = useMemo(
    () => (query.trim() ? searchNodes(session.nodes, query) : null),
    [session.nodes, query],
  );
  const highlighted = useMemo(() => new Set(selected?.transcript_refs ?? []), [selected]);

  // Where the floating chrome is, for the canvas camera (DESIGN.md §6.3).
  const layout = useMemo(() => readLayout(document.documentElement), [narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- --gap changes at the narrow breakpoint
  const detailOpen = selected !== undefined;
  // The legend stays on one row: it starts full whenever its room changes and
  // steps down while it still overflows. A phone keeps names and scrolls.
  const legendRef = useRef<HTMLUListElement>(null);
  const legendRoom = `${width}|${transcriptOpen}|${detailOpen}`;
  const [legend, setLegend] = useState<{ room: string; level: LegendLevel }>({ room: legendRoom, level: 0 });
  if (legend.room !== legendRoom) setLegend({ room: legendRoom, level: 0 });
  useLayoutEffect(() => {
    const list = legendRef.current;
    if (!list || legend.room !== legendRoom) return;
    const next = stepLegend(legend.level, list.scrollWidth > list.clientWidth + 0.5, narrow ? 1 : 2);
    if (next !== legend.level) setLegend({ room: legendRoom, level: next });
  }, [legend, legendRoom, narrow]);

  const insets = useMemo(
    () => chromeInsets(layout, { width, transcriptOpen, detailOpen }),
    [layout, width, transcriptOpen, detailOpen],
  );
  const detail = usePresence<GraphNode>(selected, reducedMotion ? 0 : PANEL_OUT_MS);

  const nodeCount = Object.keys(session.nodes).length;
  const canToggle = session.status === "running" || session.status === "paused";
  const others = sources.filter((s) => s.id !== "simulated");
  const lastChunk = session.chunks[session.chunks.length - 1];
  const ThemeIcon = THEME_ICON[theme];

  const shifts = {
    "--shift-left": `${insets.left - layout.gap}px`,
    "--shift-right": `${insets.right - layout.gap}px`,
  } as CSSProperties;

  return (
    <div className="app" style={shifts}>
      <section className="stage" aria-label="마인드맵">
        <GraphCanvas
          ref={canvasRef}
          session={session}
          selectedId={selectedId}
          searchHits={searchHits}
          reducedMotion={reducedMotion}
          insets={insets}
          themeKey={theme}
          onSelect={select}
          onPinChange={onPinChange}
        />
        {nodeCount === 0 && <p className="stage-empty">{error ?? "회의가 시작되면 여기에 개념이 나타납니다."}</p>}
      </section>

      <header className="bar">
        <div className="bar-group bar-brand glass">
          <h1 className="brand">MindPulse</h1>
          <p className="status" aria-live="polite">
            <span className="live-dot" data-status={session.status} aria-hidden="true" />
            <span className="status-text">{STATUS_TEXT[session.status]}</span>
            <time className="mono">{formatClock(session.elapsedMs)}</time>
          </p>
        </div>

        <label className="search glass">
          <SearchIcon />
          <span className="visually-hidden">개념 검색</span>
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="개념 검색"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
            }}
          />
          {searchHits ? (
            <span className="search-count mono">{searchHits.size}개</span>
          ) : (
            <kbd className="search-key" aria-hidden="true">
              /
            </kbd>
          )}
        </label>

        <div className="bar-group bar-actions glass">
          <button type="button" className="button" disabled={!canToggle} onClick={togglePause}>
            {session.status === "paused" ? <PlayIcon /> : <PauseIcon />}
            <span>{session.status === "paused" ? "재개" : "일시정지"}</span>
          </button>
          <button type="button" className="button button-primary" onClick={restart}>
            <RestartIcon />
            <span>처음부터 다시</span>
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`테마: ${THEME_LABEL[theme]}. 누르면 ${THEME_LABEL[nextTheme(theme)]}`}
            title={`테마: ${THEME_LABEL[theme]}`}
            onClick={cycleTheme}
          >
            <ThemeIcon />
          </button>
        </div>
      </header>

      {searchHits?.size === 0 && (
        <p className="stage-note glass" role="status">
          일치하는 개념이 없습니다.
        </p>
      )}

      {!narrow && (
        <button
          type="button"
          className="icon-button reopen glass"
          data-shown={!transcriptOpen}
          aria-label="트랜스크립트 열기"
          title="트랜스크립트 열기"
          inert={transcriptOpen}
          onClick={() => setTranscriptOpen(true)}
        >
          <PanelIcon />
        </button>
      )}

      <section className="panel transcript glass" data-open={transcriptOpen} aria-label="트랜스크립트">
        <button
          type="button"
          className="sheet-handle"
          aria-expanded={transcriptOpen}
          onClick={() => setTranscriptOpen((open) => !open)}
        >
          <span className="sheet-grip" aria-hidden="true" />
          <span className="sheet-title">
            <ChevronIcon />
            {transcriptOpen ? "트랜스크립트 접기" : "트랜스크립트 펼치기"}
          </span>
          {!transcriptOpen && lastChunk && (
            <span className="sheet-preview">
              <b>{lastChunk.speaker}</b> {lastChunk.text}
            </span>
          )}
        </button>
        <div className="transcript-body" inert={!transcriptOpen}>
          <div className="transcript-head">
            <div>
              <h2 className="panel-title">트랜스크립트</h2>
              <p className="source-line">
                {transportKind === "replay"
                  ? "브라우저 미리보기: Rust 엔진이 내보낸 기록을 재생합니다."
                  : "입력: 시뮬레이터(내장 회의)"}
              </p>
            </div>
            <button
              type="button"
              className="icon-button panel-close"
              aria-label="트랜스크립트 닫기"
              title="트랜스크립트 닫기"
              onClick={() => setTranscriptOpen(false)}
            >
              <PanelIcon />
            </button>
          </div>
          <TranscriptPanel
            chunks={session.chunks}
            highlighted={highlighted}
            highlightColor={selected ? KIND_CSS_VAR[selected.kind] : "var(--ink)"}
            scrollTo={scrollTo}
            query={query}
            reducedMotion={reducedMotion}
            live={session.status === "running"}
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
        </div>
      </section>

      <footer className="dock">
        <ul className="legend" aria-label="범례" data-level={legend.level} ref={legendRef}>
          {KIND_ORDER.map((kind) => (
            <li key={kind} className="chip glass" title={KIND_LABEL[kind]}>
              <KindBadge kind={kind} />
              <span className="chip-label">{KIND_LABEL[kind]}</span>
            </li>
          ))}
          {EDGE_LEGEND.map(([kind, label]) => (
            <li key={kind} className="chip chip-edge glass" title={label}>
              <EdgeSample kind={kind} />
              <span className="chip-label">{label}</span>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="icon-button dock-fit glass"
          aria-label="화면에 맞추기"
          title="화면에 맞추기 (0)"
          onClick={() => canvasRef.current?.fit()}
        >
          <FitIcon />
        </button>
      </footer>

      {detail.shown && (
        <NodeDetail
          node={detail.shown}
          session={session}
          pinned={pinned.has(detail.shown.id)}
          leaving={detail.leaving}
          onClose={() => setSelectedId(null)}
          onTogglePin={() => {
            const id = detail.shown!.id;
            const now = canvasRef.current?.togglePin(id) ?? false;
            onPinChange(id, now);
          }}
          onSelect={select}
          onShowChunk={showChunk}
        />
      )}
    </div>
  );
}
