import { memo, useEffect, useMemo, useRef } from "react";
import { type Utterance, formatClock, groupUtterances } from "../state/session";
import type { TranscriptChunk } from "../types";

interface Props {
  chunks: TranscriptChunk[];
  /** Chunks that mention the selected node. */
  highlighted: ReadonlySet<number>;
  /** CSS colour for the underline of highlighted chunks. */
  highlightColor: string;
  /** Scroll this chunk into view when it changes. */
  scrollTo: { chunkId: number; token: number } | null;
  query: string;
  reducedMotion: boolean;
}

function markQuery(text: string, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return text;
  const lower = text.toLowerCase();
  const parts: (string | { hit: string })[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(q, from);
    if (at < 0) break;
    if (at > from) parts.push(text.slice(from, at));
    parts.push({ hit: text.slice(at, at + q.length) });
    from = at + q.length;
  }
  if (parts.length === 0) return text;
  if (from < text.length) parts.push(text.slice(from));
  return parts.map((part, i) => (typeof part === "string" ? part : <mark key={i}>{part.hit}</mark>));
}

const UtteranceRow = memo(function UtteranceRow({
  utterance,
  highlighted,
  query,
}: {
  utterance: Utterance;
  highlighted: ReadonlySet<number>;
  query: string;
}) {
  return (
    <li className="utterance">
      <div className="utterance-head">
        <span className="utterance-speaker">{utterance.speaker}</span>
        <time className="utterance-time">{formatClock(utterance.startMs)}</time>
      </div>
      <p className="utterance-text">
        {utterance.chunks.map((chunk) => (
          <span
            key={chunk.id}
            data-chunk={chunk.id}
            className={highlighted.has(chunk.id) ? "chunk chunk-ref" : "chunk"}
          >
            {markQuery(chunk.text, query)}{" "}
          </span>
        ))}
      </p>
    </li>
  );
});

export function TranscriptPanel({ chunks, highlighted, highlightColor, scrollTo, query, reducedMotion }: Props) {
  const listRef = useRef<HTMLOListElement>(null);
  const stickRef = useRef(true);
  const utterances = useMemo(() => groupUtterances(chunks), [chunks]);
  const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

  // Follow the live transcript unless the reader scrolled up or picked a node.
  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    stickRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
  };

  useEffect(() => {
    const list = listRef.current;
    if (list && stickRef.current && highlighted.size === 0) {
      list.scrollTop = list.scrollHeight;
    }
  }, [chunks.length, highlighted.size]);

  useEffect(() => {
    if (!scrollTo) return;
    const target = listRef.current?.querySelector(`[data-chunk="${scrollTo.chunkId}"]`);
    if (target) {
      stickRef.current = false;
      target.scrollIntoView({ block: "center", behavior });
    }
  }, [scrollTo, behavior]);

  return (
    <ol
      ref={listRef}
      className="utterances"
      onScroll={onScroll}
      style={{ "--highlight": highlightColor } as React.CSSProperties}
      aria-label="회의 발화 기록"
      tabIndex={0}
    >
      {utterances.length === 0 && <li className="utterances-empty">아직 발화가 없습니다.</li>}
      {utterances.map((utterance) => (
        <UtteranceRow
          key={utterance.chunks[0]!.id}
          utterance={utterance}
          highlighted={highlighted}
          query={query}
        />
      ))}
    </ol>
  );
}
