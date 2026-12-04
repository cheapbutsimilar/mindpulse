import { useMemo } from "react";
import { KIND_CSS_VAR, KIND_LABEL } from "../render/theme";
import { type SessionState, formatClock, neighbours } from "../state/session";
import type { EdgeKind, GraphNode } from "../types";
import { CloseIcon, PinIcon } from "./Icons";

interface Props {
  node: GraphNode;
  session: SessionState;
  pinned: boolean;
  onClose(): void;
  onTogglePin(): void;
  onSelect(id: number): void;
  onShowChunk(chunkId: number): void;
}

const EDGE_LABEL: Record<EdgeKind, string> = {
  Relates: "관련",
  Supports: "뒷받침",
  Contradicts: "반대",
};

export function NodeDetail({ node, session, pinned, onClose, onTogglePin, onSelect, onShowChunk }: Props) {
  const mentions = useMemo(() => {
    const byId = new Map(session.chunks.map((c) => [c.id, c]));
    return node.transcript_refs.flatMap((id) => {
      const chunk = byId.get(id);
      return chunk ? [chunk] : [];
    });
  }, [node.transcript_refs, session.chunks]);

  const linked = useMemo(() => {
    const ids = neighbours(session.edges, node.id);
    return Object.values(session.edges)
      .filter((e) => e.from === node.id || e.to === node.id)
      .map((e) => ({ edge: e, other: session.nodes[e.from === node.id ? e.to : e.from] }))
      .filter((x): x is { edge: typeof x.edge; other: GraphNode } => x.other !== undefined && ids.has(x.other.id))
      .sort((a, b) => b.edge.weight - a.edge.weight);
  }, [session.edges, session.nodes, node.id]);

  const clusterLabel = session.clusterLabels[node.cluster];

  return (
    <aside className="detail" aria-label={`${node.label} 상세`}>
      <header className="detail-head">
        <div>
          <h2 className="detail-title">{node.label}</h2>
          <p className="detail-kind">
            <span className="kind-swatch" style={{ background: KIND_CSS_VAR[node.kind] }} aria-hidden="true" />
            {KIND_LABEL[node.kind]}
          </p>
        </div>
        <div className="detail-actions">
          <button
            type="button"
            className="icon-button"
            aria-pressed={pinned}
            aria-label={pinned ? "위치 고정 해제" : "위치 고정"}
            title={pinned ? "위치 고정 해제 (P)" : "위치 고정 (P)"}
            onClick={onTogglePin}
          >
            <PinIcon />
          </button>
          <button type="button" className="icon-button" aria-label="상세 닫기" title="닫기 (Esc)" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </header>

      <dl className="detail-facts">
        <div>
          <dt>언급</dt>
          <dd>{node.mentions}회</dd>
        </div>
        <div>
          <dt>처음 나온 때</dt>
          <dd className="mono">{formatClock(node.first_seen_ms)}</dd>
        </div>
        <div>
          <dt>마지막 언급</dt>
          <dd className="mono">{formatClock(node.last_seen_ms)}</dd>
        </div>
        {clusterLabel && clusterLabel !== node.label && (
          <div>
            <dt>묶음</dt>
            <dd>{clusterLabel}</dd>
          </div>
        )}
      </dl>

      {linked.length > 0 && (
        <section className="detail-section">
          <h3 className="detail-heading">연결된 개념</h3>
          <ul className="detail-links">
            {linked.map(({ edge, other }) => (
              <li key={other.id}>
                <button type="button" className="row-button" onClick={() => onSelect(other.id)}>
                  <span>{other.label}</span>
                  <span className={edge.kind === "Contradicts" ? "edge-kind edge-kind-contra" : "edge-kind"}>
                    {EDGE_LABEL[edge.kind]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="detail-section">
        <h3 className="detail-heading">언급된 발화</h3>
        <ul className="detail-mentions">
          {mentions.map((chunk) => (
            <li key={chunk.id}>
              <button type="button" className="row-button" onClick={() => onShowChunk(chunk.id)}>
                <time className="mono">{formatClock(chunk.t_ms)}</time>
                <span className="mention-speaker">{chunk.speaker}</span>
                <span className="mention-text">{chunk.text}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
