import { useMemo } from "react";
import { KIND_LABEL } from "../render/theme";
import { type SessionState, formatClock } from "../state/session";
import type { EdgeKind, GraphNode } from "../types";
import { CloseIcon, EdgeSample, GoIcon, KindBadge, PinIcon } from "./Icons";

interface Props {
  node: GraphNode;
  session: SessionState;
  pinned: boolean;
  /** True while the panel plays its closing animation. */
  leaving: boolean;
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

export function NodeDetail({ node, session, pinned, leaving, onClose, onTogglePin, onSelect, onShowChunk }: Props) {
  const mentions = useMemo(() => {
    const byId = new Map(session.chunks.map((c) => [c.id, c]));
    return node.transcript_refs.flatMap((id) => {
      const chunk = byId.get(id);
      return chunk ? [chunk] : [];
    });
  }, [node.transcript_refs, session.chunks]);

  const linked = useMemo(
    () =>
      Object.values(session.edges)
        .filter((e) => e.from === node.id || e.to === node.id)
        .flatMap((edge) => {
          const other = session.nodes[edge.from === node.id ? edge.to : edge.from];
          return other ? [{ edge, other }] : [];
        })
        .sort((a, b) => b.edge.weight - a.edge.weight),
    [session.edges, session.nodes, node.id],
  );

  const clusterLabel = session.clusterLabels[node.cluster];

  return (
    <aside
      className={leaving ? "panel detail glass is-leaving" : "panel detail glass"}
      aria-label={`${node.label} 상세`}
      inert={leaving}
    >
      <header className="detail-head">
        <KindBadge kind={node.kind} large />
        <div className="detail-name">
          <h2 className="detail-title">{node.label}</h2>
          <p className="detail-kind">{KIND_LABEL[node.kind]}</p>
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

      <div className="detail-body">
        <dl className="detail-facts">
          <div>
            <dd className="figure">{node.mentions}</dd>
            <dt>언급 횟수</dt>
          </div>
          <div>
            <dd className="figure">{formatClock(node.first_seen_ms)}</dd>
            <dt>처음 나온 때</dt>
          </div>
          <div>
            <dd className="figure">{formatClock(node.last_seen_ms)}</dd>
            <dt>마지막 언급</dt>
          </div>
        </dl>
        {clusterLabel && clusterLabel !== node.label && (
          <p className="detail-cluster">
            <span>묶음</span>
            {clusterLabel}
          </p>
        )}

        <section className="detail-section">
          <h3 className="detail-heading">
            연결된 개념
            <span className="count">{linked.length}</span>
          </h3>
          {linked.length === 0 ? (
            <p className="detail-empty">아직 다른 개념과 이어지지 않았습니다.</p>
          ) : (
            <ul className="detail-links">
              {linked.map(({ edge, other }) => (
                <li key={other.id}>
                  <button type="button" className="row-button" onClick={() => onSelect(other.id)}>
                    <KindBadge kind={other.kind} />
                    <span className="row-label">{other.label}</span>
                    <span className="edge-kind">
                      <EdgeSample kind={edge.kind} />
                      {EDGE_LABEL[edge.kind]}
                    </span>
                    <GoIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="detail-section">
          <h3 className="detail-heading">
            언급된 발화
            <span className="count">{mentions.length}</span>
          </h3>
          {mentions.length === 0 ? (
            <p className="detail-empty">이 개념이 나온 발화가 아직 없습니다.</p>
          ) : (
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
          )}
        </section>
      </div>
    </aside>
  );
}
