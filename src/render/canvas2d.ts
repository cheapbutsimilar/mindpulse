// Canvas 2D backend. Visual spec: DESIGN.md §7. Frame budget: §6.6.
//
// Anything soft (bloom, halo, node shadow, cluster disc, vignette) is a sprite
// baked once per theme and stamped with drawImage. No gradient or shadowBlur
// is created inside the frame loop.

import type { Ghost, GraphScene, SceneEdge, SceneNode } from "../graph/scene";
import type { EdgeKind, NodeKind } from "../types";
import { worldToScreen } from "./camera";
import { type Curve, edgeCurve, headOf, pointAt } from "./curve";
import { GLYPH_BOX, GLYPH_EXTENT, GLYPH_STROKE, KIND_GLYPH } from "./glyphs";
import {
  LABEL_OPTIONS,
  type LabelItem,
  type Placement,
  layoutLabels,
  rectHitsDisc,
  rectsOverlap,
  labelFloor,
  slotPlacement,
} from "./labels";
import {
  ECHO_MS,
  ECHO_SPREAD,
  LABEL_FADE_MS,
  LABEL_REST_MS,
  LIFT_HALO,
  PARTICLE_MS,
  bloomAt,
  breathHalo,
  easeInOut,
  easeOut,
  toward,
} from "./motion";
import type { GraphRenderer, ViewState } from "./renderer";
import type { Theme } from "./theme";

const SPRITE_PX = 128;
const GRID_PX = 24;
/** Radius of a steady halo (hover, selection, breathing) in node radii. */
const HALO_SPREAD = 2.3;
const SHADOW_SPREAD = 1.55;
const KINDS: readonly NodeKind[] = ["Topic", "Decision", "Action", "Question", "Risk"];

interface Sprites {
  theme: Theme;
  bloom: Record<NodeKind, HTMLCanvasElement>;
  shadow: HTMLCanvasElement;
  cluster: HTMLCanvasElement;
  vignette: HTMLCanvasElement;
  grid: HTMLCanvasElement;
  gridDpr: number;
}

interface LabelState {
  slot: number;
  alpha: number;
  /** False once the layout has dropped the label and it is fading out. */
  wanted: boolean;
  /** Milliseconds left before a dropped label may be placed again. */
  rest: number;
}

/** A soft disc of `color`: opaque at `core` of the radius, clear at the rim. */
function radialSprite(color: string, stops: readonly (readonly [number, number])[]): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_PX;
  canvas.height = SPRITE_PX;
  const ctx = canvas.getContext("2d")!;
  const half = SPRITE_PX / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  for (const [at, alpha] of stops) gradient.addColorStop(at, `rgb(0 0 0 / ${alpha})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  // Keep the alpha, replace the colour.
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  return canvas;
}

const BLOOM_STOPS = [
  [0, 1],
  [0.3, 0.62],
  [0.6, 0.22],
  [0.85, 0.05],
  [1, 0],
] as const;
const SHADOW_STOPS = [
  [0, 1],
  [0.55, 0.8],
  [0.8, 0.25],
  [1, 0],
] as const;
const CLUSTER_STOPS = [
  [0, 0.55],
  [0.6, 0.42],
  [0.88, 0.12],
  [1, 0],
] as const;
const VIGNETTE_STOPS = [
  [0, 0],
  [0.55, 0],
  [1, 1],
] as const;

function gridTile(color: string, dpr: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const size = Math.round(GRID_PX * dpr);
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, dpr, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

export class Canvas2DRenderer implements GraphRenderer {
  readonly backend = "canvas2d" as const;
  private readonly ctx: CanvasRenderingContext2D;
  private sprites: Sprites | null = null;
  private gridPattern: CanvasPattern | null = null;
  private readonly glyphs = new Map<NodeKind, Path2D>();
  private readonly labels = new Map<number, LabelState>();
  private readonly textWidths = new Map<string, number>();
  private textFont = "";
  private lastTime = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available");
    this.ctx = ctx;
    for (const kind of KINDS) this.glyphs.set(kind, new Path2D(KIND_GLYPH[kind].d));
  }

  destroy(): void {
    this.sprites = null;
    this.gridPattern = null;
    this.labels.clear();
    this.textWidths.clear();
  }

  draw(scene: GraphScene, view: ViewState): boolean {
    const { ctx, canvas } = this;
    const { camera, viewport, dpr, theme } = view;

    const pw = Math.round(viewport.width * dpr);
    const ph = Math.round(viewport.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const sprites = this.spritesFor(theme, dpr);

    const dt = Math.min(100, Math.max(0, scene.time - this.lastTime));
    this.lastTime = scene.time;

    this.drawBackground(view, sprites, pw, ph);

    // World space from here on.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(viewport.width / 2, viewport.height / 2);
    ctx.scale(camera.k, camera.k);
    ctx.translate(-camera.x, -camera.y);

    const nodes = scene
      .list()
      .filter((n) => n.held === null && n.opacity > 0)
      .sort((a, b) => a.lift - b.lift || a.weight - b.weight);

    this.drawClusters(nodes, sprites);
    const curves = this.drawEdges(scene, view);
    this.drawParticles(scene, curves, view, sprites);
    for (const ghost of scene.ghosts) this.drawGhost(scene, ghost, view, sprites);
    this.drawEchoes(scene, view);
    for (const node of nodes) this.drawUnder(scene, node, view, sprites);
    for (const node of nodes) this.drawNode(node, view);

    // Labels are laid out and drawn in screen space.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return this.drawLabels(scene, nodes, view, dt);
  }

  // ----- sprites and background --------------------------------------------

  private spritesFor(theme: Theme, dpr: number): Sprites {
    let sprites = this.sprites;
    if (!sprites || sprites.theme !== theme) {
      const bloom = {} as Record<NodeKind, HTMLCanvasElement>;
      for (const kind of KINDS) bloom[kind] = radialSprite(theme.kind[kind], BLOOM_STOPS);
      sprites = {
        theme,
        bloom,
        shadow: radialSprite(theme.nodeShadow, SHADOW_STOPS),
        cluster: radialSprite(theme.sunken, CLUSTER_STOPS),
        vignette: radialSprite(theme.bgDeep, VIGNETTE_STOPS),
        grid: gridTile(theme.gridDot, dpr),
        gridDpr: dpr,
      };
      this.sprites = sprites;
      this.gridPattern = null;
      this.textWidths.clear();
    } else if (sprites.gridDpr !== dpr) {
      sprites.grid = gridTile(theme.gridDot, dpr);
      sprites.gridDpr = dpr;
      this.gridPattern = null;
    }
    if (!this.gridPattern) this.gridPattern = this.ctx.createPattern(sprites.grid, "repeat");
    return sprites;
  }

  /** Flat fill, vignette towards the edges, and a dot grid that follows the camera. */
  private drawBackground(view: ViewState, sprites: Sprites, pw: number, ph: number): void {
    const { ctx } = this;
    const { camera, viewport, dpr, theme } = view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, pw, ph);

    // The vignette sprite is a square; stretch it so its rim sits past the corners.
    const reach = Math.hypot(pw, ph) * 0.62;
    ctx.drawImage(sprites.vignette, pw / 2 - reach, ph / 2 - reach, reach * 2, reach * 2);

    if (this.gridPattern) {
      // Keep the dot spacing between 0.75x and 1.5x by stepping in powers of two.
      const s = camera.k / Math.pow(2, Math.round(Math.log2(camera.k)));
      const tile = sprites.grid.width * s;
      const ox = (((viewport.width / 2 - camera.x * camera.k) * dpr) % tile) - tile;
      const oy = (((viewport.height / 2 - camera.y * camera.k) * dpr) % tile) - tile;
      ctx.setTransform(s, 0, 0, s, ox, oy);
      ctx.fillStyle = this.gridPattern;
      ctx.fillRect(0, 0, (pw + tile * 2) / s, (ph + tile * 2) / s);
    }
  }

  /** A soft disc behind every cluster of three or more nodes. */
  private drawClusters(nodes: readonly SceneNode[], sprites: Sprites): void {
    const { ctx } = this;
    const groups = new Map<number, SceneNode[]>();
    for (const node of nodes) {
      const list = groups.get(node.cluster);
      if (list) list.push(node);
      else groups.set(node.cluster, [node]);
    }
    ctx.globalAlpha = 1;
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
      reach = (reach + 30) * 1.12;
      ctx.drawImage(sprites.cluster, cx - reach, cy - reach, reach * 2, reach * 2);
    }
  }

  // ----- edges --------------------------------------------------------------

  /**
   * Curved edges, batched: every edge with the same kind, width and opacity
   * goes into one path. Returns the full curves for the particles.
   */
  private drawEdges(scene: GraphScene, view: ViewState): Map<SceneEdge, Curve> {
    const { ctx } = this;
    const { theme, camera } = view;
    const curves = new Map<SceneEdge, Curve>();
    const batches = new Map<string, { path: Path2D; kind: EdgeKind; width: number; alpha: number }>();
    const hairline = 0.75 / camera.k;

    for (const edge of scene.edges) {
      const { a, b } = edge;
      if (a.held || b.held) continue;
      const curve = edgeCurve(this.end(a), this.end(b));
      if (!curve) continue;
      curves.set(edge, curve);
      const progress = easeOut(scene.traceProgress(edge));
      if (progress <= 0) continue;

      const base = edge.kind === "Supports" ? 0.9 : edge.kind === "Relates" ? 0.85 : 1;
      const alpha = Math.round(base * edge.emphasis * edge.opacity * Math.min(a.opacity, b.opacity) * 20) / 20;
      if (alpha <= 0) continue;
      const weight = Math.min(edge.weight, 6);
      const width =
        edge.kind === "Supports"
          ? 1.6 + Math.round(weight) * 0.25
          : edge.kind === "Relates"
            ? 1 + Math.round(weight / 2) * 0.24
            : 1.4;
      const key = `${edge.kind}|${width}|${alpha}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = { path: new Path2D(), kind: edge.kind, width, alpha };
        batches.set(key, batch);
      }
      const part = progress < 1 ? headOf(curve, progress) : curve;
      batch.path.moveTo(part.x0, part.y0);
      batch.path.quadraticCurveTo(part.cx, part.cy, part.x1, part.y1);
    }

    ctx.lineCap = "round";
    for (const batch of batches.values()) {
      ctx.globalAlpha = batch.alpha;
      ctx.lineWidth = Math.max(batch.width, hairline);
      if (batch.kind === "Contradicts") {
        ctx.strokeStyle = theme.kind.Risk;
        ctx.setLineDash([5, 5]);
      } else {
        ctx.strokeStyle = batch.kind === "Supports" ? theme.edgeStrong : theme.edge;
        ctx.setLineDash([]);
      }
      ctx.stroke(batch.path);
    }
    ctx.setLineDash([]);
    ctx.lineCap = "butt";
    ctx.globalAlpha = 1;
    return curves;
  }

  private end(node: SceneNode) {
    return { id: node.id, x: node.x, y: node.y, r: node.radius * node.scale.value };
  }

  /** One light per reinforced edge, travelling along the curve once. */
  private drawParticles(scene: GraphScene, curves: Map<SceneEdge, Curve>, view: ViewState, sprites: Sprites): void {
    const { ctx } = this;
    for (const particle of scene.particles) {
      const curve = curves.get(particle.edge);
      if (!curve) continue;
      const t = Math.min(1, (scene.time - particle.startedAt) / PARTICLE_MS);
      const along = easeInOut(t);
      const { x, y } = pointAt(curve, particle.reverse ? 1 - along : along);
      const target = particle.reverse ? particle.edge.a : particle.edge.b;
      // Fade in and out at the two ends.
      const alpha = Math.sin(Math.PI * t) * particle.edge.emphasis;
      const size = 9 / Math.sqrt(view.camera.k);
      ctx.globalAlpha = alpha * Math.min(1, view.theme.bloom * 2);
      ctx.drawImage(sprites.bloom[target.kind], x - size, y - size, size * 2, size * 2);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = view.theme.kind[target.kind];
      ctx.beginPath();
      ctx.arc(x, y, size * 0.24, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // ----- nodes --------------------------------------------------------------

  private drawGhost(scene: GraphScene, ghost: Ghost, view: ViewState, sprites: Sprites): void {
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
    const radius = Math.max(ghost.radius * scale, 0.5);
    const alpha = 1 - t;
    ctx.globalAlpha = alpha;
    const shadow = radius * SHADOW_SPREAD;
    ctx.drawImage(sprites.shadow, x - shadow, y - shadow + 2, shadow * 2, shadow * 2);
    this.body(x, y, radius, ghost.kind, alpha, 0, view);
    ctx.globalAlpha = 1;
  }

  /** The ring left where a merge landed. */
  private drawEchoes(scene: GraphScene, view: ViewState): void {
    const { ctx } = this;
    for (const echo of scene.echoes) {
      const node = scene.nodes.get(echo.node);
      if (!node) continue;
      const e = easeOut((scene.time - echo.startedAt) / ECHO_MS);
      ctx.globalAlpha = 0.5 * (1 - e) * node.emphasis;
      ctx.lineWidth = 2 - e;
      ctx.strokeStyle = view.theme.kind[echo.kind];
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius * node.scale.value + ECHO_SPREAD * e, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** What sits under a node: its shadow, and a halo when it has reason to glow. */
  private drawUnder(scene: GraphScene, node: SceneNode, view: ViewState, sprites: Sprites): void {
    const { ctx } = this;
    const radius = Math.max(node.radius * node.scale.value, 0.5);
    const alpha = node.emphasis * node.opacity;

    ctx.globalAlpha = alpha;
    const shadow = radius * SHADOW_SPREAD;
    ctx.drawImage(sprites.shadow, node.x - shadow, node.y - shadow + 2, shadow * 2, shadow * 2);

    // Halo: the strongest of spawn bloom, breathing, and hover or selection.
    let strength = node.lift * LIFT_HALO;
    let spread = HALO_SPREAD;
    if (scene.breathing.has(node.id)) strength = Math.max(strength, breathHalo(scene.time - node.touchedAt));
    if (node.bloomAt >= 0) {
      const bloom = bloomAt(scene.time - node.bloomAt);
      if (bloom.strength > strength) {
        strength = bloom.strength;
        spread = bloom.spread;
      }
    }
    if (strength > 0.01) {
      const size = radius * spread;
      ctx.globalAlpha = alpha * strength * view.theme.bloom;
      ctx.drawImage(sprites.bloom[node.kind], node.x - size, node.y - size, size * 2, size * 2);
    }
    ctx.globalAlpha = 1;
  }

  /** Body, tint, sheen, kind ring, outer ring and glyph. */
  private body(x: number, y: number, radius: number, kind: NodeKind, alpha: number, lift: number, view: ViewState): void {
    const { ctx } = this;
    const { theme } = view;
    const color = theme.kind[kind];

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = theme.nodeFill;
    ctx.fill();
    ctx.globalAlpha = alpha * theme.nodeTint;
    ctx.fillStyle = color;
    ctx.fill();

    ctx.globalAlpha = alpha;
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();

    if (radius > 6) {
      // Light catching the upper inside edge.
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = theme.nodeSheen;
      ctx.beginPath();
      ctx.arc(x, y, radius - 2.6, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
    }

    ctx.globalAlpha = alpha * (0.28 + 0.32 * lift);
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius + 3 + 3 * lift, 0, Math.PI * 2);
    ctx.stroke();

    const size = Math.min(radius * 0.42, 8);
    if (size >= 3) this.glyph(kind, x, y, size, color, alpha);
  }

  private glyph(kind: NodeKind, x: number, y: number, size: number, color: string, alpha: number): void {
    const { ctx } = this;
    const path = this.glyphs.get(kind)!;
    const scale = size / GLYPH_EXTENT;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.translate(-GLYPH_BOX / 2, -GLYPH_BOX / 2);
    if (KIND_GLYPH[kind].filled) {
      ctx.fillStyle = color;
      ctx.fill(path);
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(GLYPH_STROKE, 1.6 / scale);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(path);
    }
    ctx.restore();
  }

  private drawNode(node: SceneNode, view: ViewState): void {
    const { ctx } = this;
    const { theme, camera } = view;
    const radius = Math.max(node.radius * node.scale.value, 0.5);
    const alpha = node.emphasis * node.opacity;
    this.body(node.x, node.y, radius, node.kind, alpha, node.lift, view);

    if (node.pinned) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = theme.ink;
      ctx.beginPath();
      ctx.arc(node.x + radius * 0.71, node.y - radius * 0.71, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rings in screen pixels, whatever the zoom.
    const ring = (offset: number, width: number, dash: number[] | null) => {
      ctx.lineWidth = width / camera.k;
      ctx.strokeStyle = theme.ink;
      if (dash) ctx.setLineDash(dash.map((d) => d / camera.k));
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + 3 + 3 * node.lift + offset / camera.k, 0, Math.PI * 2);
      ctx.stroke();
      if (dash) ctx.setLineDash([]);
    };
    ctx.globalAlpha = node.opacity;
    if (node.id === view.selectedId) ring(4, 1.5, null);
    else if (view.searchHits?.has(node.id)) ring(4, 1.5, [3, 3]);
    if (node.id === view.focusId) ring(8, 3, null);
    ctx.globalAlpha = 1;
  }

  // ----- labels -------------------------------------------------------------

  private measure(label: string, font: string): number {
    if (font !== this.textFont) {
      this.textFont = font;
      this.textWidths.clear();
    }
    let width = this.textWidths.get(label);
    if (width === undefined) {
      this.ctx.font = font;
      width = this.ctx.measureText(label).width;
      this.textWidths.set(label, width);
    }
    return width;
  }

  private drawLabels(scene: GraphScene, nodes: readonly SceneNode[], view: ViewState, dt: number): boolean {
    const { ctx, labels } = this;
    const { camera, viewport, theme } = view;
    const font = `500 ${theme.labelPx}px ${theme.fontUi}`;
    const height = theme.labelPx + 2;
    const floor = labelFloor(nodes.map((node) => node.weight), camera.k);

    const items = new Map<number, LabelItem>();
    const discs: { id: number; x: number; y: number; r: number }[] = [];
    for (const node of nodes) {
      const at = worldToScreen(node, camera, viewport);
      const r = node.radius * node.scale.value * camera.k;
      const force = node.id === view.selectedId || node.id === view.hoverId || node.id === view.focusId;
      const hit = view.searchHits?.has(node.id) === true;
      // Leave room for the outer ring, and for the selection, search and focus
      // rings, which are drawn in screen pixels outside it.
      let rim = (3 + 3 * node.lift) * camera.k;
      if (node.id === view.focusId) rim += 10;
      else if (node.id === view.selectedId || hit) rim += 5;
      const disc = { id: node.id, x: at.x, y: at.y, r: r + rim };
      discs.push(disc);
      if (node.scale.value < 0.5 || node.opacity < 0.3) continue;
      if (!force && !hit && node.weight < floor) continue;
      // A label that was just dropped rests before it competes again.
      const resting = labels.get(node.id);
      if (!force && resting && !resting.wanted && resting.rest > 0) continue;
      // Off-screen labels are not worth a slot.
      if (at.x < -80 || at.y < -40 || at.x > viewport.width + 80 || at.y > viewport.height + 40) continue;
      items.set(node.id, {
        id: node.id,
        x: disc.x,
        y: disc.y,
        r: disc.r,
        w: this.measure(node.label, font),
        h: height,
        priority: (hit ? 1e5 : 0) + (scene.breathing.has(node.id) ? 1e4 : 0) + node.emphasis * 1e3 + node.weight,
        force,
        previous: labels.get(node.id)?.slot,
      });
    }
    // Nodes that are fading away after a merge still cover what is under them.
    for (const ghost of scene.ghosts) {
      const at = worldToScreen(ghost, camera, viewport);
      discs.push({ id: -1, x: at.x, y: at.y, r: (ghost.radius + 3) * camera.k });
    }
    const placed = layoutLabels([...items.values()], discs);

    // Fade labels in and out instead of popping.
    for (const [id, placement] of placed) {
      const state = labels.get(id);
      if (state) {
        state.slot = placement.slot;
        state.wanted = true;
      } else {
        labels.set(id, { slot: placement.slot, alpha: 0, wanted: true, rest: 0 });
      }
    }
    let animating = false;
    const rects = [...placed.values()].map((placement) => placement.rect);
    const drawn: { node: SceneNode; placement: Placement; alpha: number }[] = [];
    for (const [id, state] of labels) {
      const node = scene.nodes.get(id);
      const item = items.get(id);
      const keep = placed.get(id);
      if (!keep && state.wanted) {
        state.wanted = false;
        state.rest = scene.reducedMotion ? 0 : LABEL_REST_MS;
      }
      if (!keep) state.rest = Math.max(0, state.rest - dt);
      state.alpha = toward(state.alpha, state.wanted ? 1 : 0, dt, scene.reducedMotion ? 0 : LABEL_FADE_MS);
      if (!node || (!state.wanted && state.alpha <= 0 && state.rest <= 0)) {
        labels.delete(id);
        continue;
      }
      if (state.alpha !== (state.wanted ? 1 : 0) || (!state.wanted && state.rest > 0)) animating = true;
      if (keep) {
        drawn.push({ node, placement: keep, alpha: state.alpha * node.emphasis * node.opacity });
        continue;
      }
      if (state.alpha <= 0) continue;
      // On its way out: it must not sit on a label that took its place, nor on
      // a node that moved under it. Then it goes at once.
      const at = worldToScreen(node, camera, viewport);
      const r = node.radius * node.scale.value * camera.k + 3 * camera.k;
      const leaving = slotPlacement(
        item ?? { id, x: at.x, y: at.y, r, w: this.measure(node.label, font), h: height, priority: 0, force: false },
        state.slot,
      );
      const covered =
        rects.some((rect) => rectsOverlap(leaving.rect, rect, LABEL_OPTIONS.gapX, LABEL_OPTIONS.pad)) ||
        discs.some((disc) => disc.id !== id && rectHitsDisc(leaving.rect, disc, LABEL_OPTIONS.pad));
      if (covered) {
        state.alpha = 0;
        continue;
      }
      drawn.push({ node, placement: leaving, alpha: state.alpha * node.emphasis * node.opacity });
    }

    // Leader lines first, in one path per opacity step.
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.edge;
    for (const { placement, alpha } of drawn) {
      if (!placement.leader || alpha <= 0) continue;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(placement.leader.x0, placement.leader.y0);
      ctx.lineTo(placement.leader.x1, placement.leader.y1);
      ctx.stroke();
    }

    ctx.font = font;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.strokeStyle = theme.bg;
    ctx.fillStyle = theme.ink;
    for (const { node, placement, alpha } of drawn) {
      if (alpha <= 0) continue;
      ctx.globalAlpha = alpha;
      const x = Math.round(placement.rect.x);
      const y = Math.round(placement.rect.y) + 1;
      ctx.strokeText(node.label, x, y);
      ctx.fillText(node.label, x, y);
    }
    ctx.lineJoin = "miter";
    ctx.globalAlpha = 1;
    return animating;
  }
}
