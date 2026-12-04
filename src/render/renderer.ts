import type { GraphScene } from "../graph/scene";
import type { Camera, Viewport } from "./camera";
import { Canvas2DRenderer } from "./canvas2d";
import type { Theme } from "./theme";

/** Everything a renderer needs besides the scene itself. */
export interface ViewState {
  camera: Camera;
  viewport: Viewport;
  dpr: number;
  theme: Theme;
  selectedId: number | null;
  hoverId: number | null;
  /** Node with keyboard focus. */
  focusId: number | null;
  /** Nodes to keep at full strength while a node is selected. */
  related: ReadonlySet<number> | null;
  /** Nodes matching the search field, or null when the field is empty. */
  searchHits: ReadonlySet<number> | null;
}

/**
 * The drawing backend. The scene and all interaction code only talk to this
 * interface, so a WebGL backend can replace Canvas 2D without touching them.
 */
export interface GraphRenderer {
  readonly backend: RendererBackend;
  draw(scene: GraphScene, view: ViewState): void;
  destroy(): void;
}

export type RendererBackend = "canvas2d" | "webgl";

const BACKENDS: Record<RendererBackend, (canvas: HTMLCanvasElement) => GraphRenderer> = {
  canvas2d: (canvas) => new Canvas2DRenderer(canvas),
  // Not implemented yet: a WebGL request gets the Canvas 2D renderer.
  webgl: (canvas) => new Canvas2DRenderer(canvas),
};

/** Create a renderer for `canvas`. Only Canvas 2D is implemented. */
export function createRenderer(canvas: HTMLCanvasElement, preferred: RendererBackend = "canvas2d"): GraphRenderer {
  return BACKENDS[preferred](canvas);
}
