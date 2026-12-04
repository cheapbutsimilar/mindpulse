import type { Ghost, GraphScene, SceneNode } from "../graph/scene";
import type { NodeKind } from "../types";
import { GLOW_MS, GLOW_SPREAD, SPLIT_LINE_MS, easeOut } from "./motion";
import type { GraphRenderer, ViewState } from "./renderer";

const LABEL_PX = 12;
const DIMMED = 0.25;
/** Below this zoom only heavy or highlighted nodes keep their label. */
const LABEL_ZOOM = 0.6;

export class Canvas2DRenderer implements GraphRenderer {
  readonly backend = "canvas2d" as const;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available");
    this.ctx = ctx;
  }

  destroy(): void {
    // Nothing to release for Canvas 2D.
  }

  draw(scene: GraphScene, view: ViewState): void {
    const { ctx, canvas } = this;
    const { camera, viewport, dpr, theme } = view;

    const pw = Math.round(viewport.width * dpr);
    const ph = Math.round(viewport.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    // World space from here on.
    ctx.translate(viewport.width / 2, viewport.height / 2);
    ctx.scale(camera.k, camera.k);
    ctx.translate(-camera.x, -camera.y);

    const strength = (id: number): number => {
      if (view.searchHits && !view.searchHits.has(id)) return DIMMED;
      if (view.selectedId !== null && id !== view.selectedId && !view.related?.has(id)) return DIMMED;
      return 1;
    };

    this.drawClusters(scene, view);
    this.drawEdges(scene, view, strength);
    for (const ghost of scene.ghosts) this.drawGhost(scene, ghost, view);

    const nodes = [...scene.list()].sort((a, b) => a.weight - b.weight);
    for (const node of nodes) this.drawNode(scene, node, view, strength(node.id));
    for (const node of nodes) this.drawLabel(node, view, strength(node.id));
  }

  /** A soft disc behind every cluster of three or more nodes. */
  private drawClusters(scene: GraphScene, view: ViewState): void {
    const { ctx } = this;
    const groups = new Map<number, SceneNode[]>();
    for (const node of scene.list()) {
      const list = groups.get(node.cluster);
      if (list) list.push(node);
      else groups.set(node.cluster, [node]);
    }
    for (const members of groups.values()) {
      if (members.length < 3) continue;
      let cx = 0;
      let cy = 0;
      for (const m of members) {
        cx += m.x;
        cy += m.y;
      }
      cx /= members.length;
      cy /= members.length;
      let reach = 0;
      for (const m of members) reach = Math.max(reach, Math.hypot(m.x - cx, m.y - cy) + m.radius);
      reach += 26;

      ctx.globalAlpha = 0.55;
      ctx.fillStyle = view.theme.sunken;
      ctx.beginPath();
      ctx.arc(cx, cy, reach, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawEdges(scene: GraphScene, view: ViewState, strength: (id: number) => number): void {
    const { ctx } = this;
    const { theme } = view;
    for (const edge of scene.edges) {
      const { a, b } = edge;
      let alpha = Math.min(strength(a.id), strength(b.id)) * Math.min(a.opacity, b.opacity);
      if (view.selectedId !== null && a.id !== view.selectedId && b.id !== view.selectedId) {
        alpha = Math.min(alpha, DIMMED);
      }

      // A fresh split child draws its line from the parent outward.
      let progress = 1;
      const split = a.splitFrom?.parent === b.id ? a : b.splitFrom?.parent === a.id ? b : null;
      if (split?.splitFrom) {
        progress = easeOut((scene.time - split.splitFrom.at) / SPLIT_LINE_MS);
      }
      const from = split === a ? b : a;
      const to = split === a ? a : b;
      const tx = from.x + (to.x - from.x) * progress;
      const ty = from.y + (to.y - from.y) * progress;

      ctx.globalAlpha = alpha * (edge.kind === "Relates" ? 0.9 : 1);
      ctx.lineWidth = edge.kind === "Supports" ? 1.5 + Math.min(edge.weight, 6) * 0.25 : 1 + Math.min(edge.weight, 6) * 0.15;
      if (edge.kind === "Contradicts") {
        ctx.strokeStyle = theme.kind.Risk;
        ctx.setLineDash([6, 5]);
      } else {
        ctx.strokeStyle = edge.kind === "Supports" ? theme.muted : theme.line;
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  private drawGhost(scene: GraphScene, ghost: Ghost, view: ViewState): void {
    const { ctx } = this;
    const t = Math.min(1, (scene.time - ghost.startedAt) / ghost.duration);
    let x = ghost.x;
    let y = ghost.y;
    let scale = 1 - 0.4 * t;
    if (ghost.mode === "merge") {
      const target = ghost.into === null ? undefined : scene.nodes.get(ghost.into);
      if (target) {
        const e = easeOut(t);
        x += (target.x - x) * e;
        y += (target.y - y) * e;
      }
      scale = 1 - easeOut(t);
    }
    ctx.globalAlpha = 1 - t;
    this.disc(x, y, Math.max(ghost.radius * scale, 0.5), view, ghost.kind, 2);
    ctx.globalAlpha = 1;
  }

  private disc(x: number, y: number, radius: number, view: ViewState, kind: NodeKind, stroke: number): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = view.theme.surface;
    ctx.fill();
    ctx.lineWidth = stroke;
    ctx.strokeStyle = view.theme.kind[kind];
    ctx.stroke();
  }

  private drawNode(scene: GraphScene, node: SceneNode, view: ViewState, strength: number): void {
    const { ctx } = this;
    const { theme } = view;
    const radius = Math.max(node.radius * node.scale.value, 0.5);
    const alpha = strength * node.opacity;
    const color = theme.kind[node.kind];

    if (node.glowAt >= 0) {
      const t = Math.min(1, (scene.time - node.glowAt) / GLOW_MS);
      const e = easeOut(t);
      ctx.globalAlpha = 0.5 * (1 - e) * alpha;
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + GLOW_SPREAD * e, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalAlpha = alpha;
    this.disc(node.x, node.y, radius, view, node.kind, node.id === view.hoverId ? 3 : 2);
    this.drawKindGlyph(node, radius, color);

    if (node.pinned) {
      ctx.fillStyle = theme.ink;
      ctx.beginPath();
      ctx.arc(node.x + radius * 0.62, node.y - radius * 0.62, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const ring = (offset: number, width: number) => {
      ctx.lineWidth = width / view.camera.k;
      ctx.strokeStyle = theme.ink;
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + offset / view.camera.k, 0, Math.PI * 2);
      ctx.stroke();
    };
    ctx.globalAlpha = 1;
    if (node.id === view.selectedId) ring(4, 2);
    if (node.id === view.focusId) ring(7, 3);
    if (view.searchHits?.has(node.id) && node.id !== view.selectedId) ring(4, 1.5);
  }

  /** A small mark inside the node so that kind is not carried by colour alone. */
  private drawKindGlyph(node: SceneNode, radius: number, color: string): void {
    const { ctx } = this;
    const s = Math.min(radius * 0.42, 8);
    if (node.kind === "Topic" || s < 3) return;
    const { x, y } = node;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1.5, s * 0.28);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    switch (node.kind) {
      case "Decision": // check mark
        ctx.moveTo(x - s, y);
        ctx.lineTo(x - s * 0.3, y + s * 0.7);
        ctx.lineTo(x + s, y - s * 0.7);
        ctx.stroke();
        break;
      case "Action": // arrow
        ctx.moveTo(x - s, y);
        ctx.lineTo(x + s, y);
        ctx.moveTo(x + s * 0.3, y - s * 0.7);
        ctx.lineTo(x + s, y);
        ctx.lineTo(x + s * 0.3, y + s * 0.7);
        ctx.stroke();
        break;
      case "Risk": // exclamation mark
        ctx.moveTo(x, y - s);
        ctx.lineTo(x, y + s * 0.2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y + s * 0.9, ctx.lineWidth * 0.6, 0, Math.PI * 2);
        ctx.fill();
        break;
      case "Question": // question mark
        ctx.arc(x, y - s * 0.4, s * 0.55, Math.PI, Math.PI * 2.5);
        ctx.lineTo(x, y + s * 0.35);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y + s * 0.95, ctx.lineWidth * 0.6, 0, Math.PI * 2);
        ctx.fill();
        break;
    }
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
  }

  private drawLabel(node: SceneNode, view: ViewState, strength: number): void {
    const { ctx } = this;
    const { camera, theme } = view;
    const highlighted =
      node.id === view.selectedId ||
      node.id === view.hoverId ||
      node.id === view.focusId ||
      view.searchHits?.has(node.id) === true;
    if (camera.k < LABEL_ZOOM && node.weight < 2 && !highlighted) return;
    if (node.scale.value < 0.5) return;

    // Constant size on screen, whatever the zoom.
    const px = LABEL_PX / camera.k;
    ctx.globalAlpha = strength * node.opacity;
    ctx.font = `500 ${px}px ${theme.fontUi}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const y = node.y + node.radius * node.scale.value + 5 / camera.k;
    ctx.lineWidth = 3 / camera.k;
    ctx.lineJoin = "round";
    ctx.strokeStyle = theme.bg;
    ctx.strokeText(node.label, node.x, y);
    ctx.fillStyle = theme.ink;
    ctx.fillText(node.label, node.x, y);
    ctx.lineJoin = "miter";
    ctx.globalAlpha = 1;
  }
}
