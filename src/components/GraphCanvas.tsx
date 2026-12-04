import { type RefObject, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { GraphScene, type SceneNode } from "../graph/scene";
import {
  type Camera,
  type Point,
  fitTo,
  nearestInDirection,
  panBy,
  screenToWorld,
  zoomAt,
} from "../render/camera";
import { type GraphRenderer, type ViewState, createRenderer } from "../render/renderer";
import { KIND_LABEL, type Theme, readTheme } from "../render/theme";
import type { SessionState } from "../state/session";

export interface GraphCanvasHandle {
  /** Re-centre the view on the whole graph and follow it again. */
  fit(): void;
  /** Pin or release a node. Returns the new pinned state. */
  togglePin(id: number): boolean;
  isPinned(id: number): boolean;
  focus(): void;
}

interface Props {
  ref: RefObject<GraphCanvasHandle | null>;
  session: SessionState;
  selectedId: number | null;
  related: ReadonlySet<number> | null;
  searchHits: ReadonlySet<number> | null;
  reducedMotion: boolean;
  onSelect(id: number | null): void;
  onPinChange(id: number, pinned: boolean): void;
}

const DRAG_THRESHOLD = 4;
const ARROWS: Record<string, Point> = {
  ArrowRight: { x: 1, y: 0 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowDown: { x: 0, y: 1 },
  ArrowUp: { x: 0, y: -1 },
};

interface PointerState {
  x: number;
  y: number;
  startX: number;
  startY: number;
}

interface Gesture {
  pointers: Map<number, PointerState>;
  dragNode: SceneNode | null;
  moved: boolean;
  pinchDistance: number;
}

export function GraphCanvas({
  ref,
  session,
  selectedId,
  related,
  searchHits,
  reducedMotion,
  onSelect,
  onPinChange,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GraphScene | null>(null);
  const rendererRef = useRef<GraphRenderer | null>(null);
  const themeRef = useRef<Theme | null>(null);
  const cameraRef = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const viewportRef = useRef({ width: 0, height: 0 });
  /** Follow the graph until the user pans or zooms. */
  const followRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const dirtyRef = useRef(true);
  const gestureRef = useRef<Gesture>({ pointers: new Map(), dragNode: null, moved: false, pinchDistance: 0 });
  const viewRef = useRef({ selectedId, related, searchHits, hoverId: null as number | null, focusId: null as number | null });

  const [focusId, setFocusId] = useState<number | null>(null);
  const [cursor, setCursor] = useState<"default" | "pointer" | "grabbing">("default");
  const [announcement, setAnnouncement] = useState("");

  if (sceneRef.current === null) sceneRef.current = new GraphScene();
  const scene = sceneRef.current;

  // ----- render loop --------------------------------------------------------

  const frame = useCallback(
    (now: number) => {
      rafRef.current = null;
      const renderer = rendererRef.current;
      const theme = themeRef.current;
      const viewport = viewportRef.current;
      if (!renderer || !theme || viewport.width === 0) return;

      const dt = Math.min(50, now - lastFrameRef.current);
      lastFrameRef.current = now;
      const started = performance.now();
      scene.advance(dt);

      let cameraMoving = false;
      if (followRef.current && scene.nodes.size > 0) {
        const target = fitTo(
          scene.list().map((n) => ({ x: n.x, y: n.y, r: n.radius + 24 })),
          viewport,
        );
        const camera = cameraRef.current;
        const ease = scene.reducedMotion ? 1 : 0.08;
        const next = {
          x: camera.x + (target.x - camera.x) * ease,
          y: camera.y + (target.y - camera.y) * ease,
          k: camera.k + (target.k - camera.k) * ease,
        };
        cameraMoving =
          Math.abs(next.x - target.x) > 0.3 || Math.abs(next.y - target.y) > 0.3 || Math.abs(next.k - target.k) > 0.002;
        cameraRef.current = cameraMoving ? next : target;
      }

      const view: ViewState = {
        camera: cameraRef.current,
        viewport,
        dpr: window.devicePixelRatio || 1,
        theme,
        ...viewRef.current,
      };
      renderer.draw(scene, view);
      dirtyRef.current = false;

      const debug = (window as unknown as { __mindpulse?: { frames: number; workMs: number; nodes: number } }).__mindpulse;
      if (debug) {
        debug.frames += 1;
        debug.workMs += performance.now() - started;
        debug.nodes = scene.nodes.size;
      }

      if (scene.isActive() || cameraMoving || dirtyRef.current) {
        rafRef.current = requestAnimationFrame(frame);
      }
    },
    [scene],
  );

  /** Make sure at least one more frame is drawn. The loop sleeps when idle. */
  const wake = useCallback(() => {
    dirtyRef.current = true;
    if (rafRef.current === null) {
      lastFrameRef.current = performance.now();
      rafRef.current = requestAnimationFrame(frame);
    }
  }, [frame]);

  // ----- setup --------------------------------------------------------------

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    rendererRef.current = createRenderer(canvas);
    themeRef.current = readTheme(canvas);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      viewportRef.current = { width: rect.width, height: rect.height };
      wake();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      themeRef.current = readTheme(canvas);
      wake();
    };
    scheme.addEventListener("change", onScheme);

    // React registers wheel listeners as passive; zooming must cancel scrolling.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      followRef.current = false;
      cameraRef.current = zoomAt(cameraRef.current, point, Math.exp(-event.deltaY * 0.0015), viewportRef.current);
      wake();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      observer.disconnect();
      scheme.removeEventListener("change", onScheme);
      canvas.removeEventListener("wheel", onWheel);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, [wake]);

  // ----- state → scene ------------------------------------------------------

  useEffect(() => {
    scene.reducedMotion = reducedMotion;
  }, [scene, reducedMotion]);

  useEffect(() => {
    if (session.chunks.length === 0) {
      scene.reset();
      followRef.current = true;
      cameraRef.current = { x: 0, y: 0, k: 1 };
    }
    scene.sync(session);
    wake();
  }, [scene, session, wake]);

  useEffect(() => {
    viewRef.current = { ...viewRef.current, selectedId, related, searchHits, focusId };
    wake();
  }, [selectedId, related, searchHits, focusId, wake]);

  const describe = useCallback(
    (id: number) => {
      const node = session.nodes[id];
      if (!node) return "";
      return `${node.label}, ${KIND_LABEL[node.kind]}, 언급 ${node.mentions}회`;
    },
    [session.nodes],
  );

  useImperativeHandle(
    ref,
    () => ({
      fit() {
        followRef.current = true;
        wake();
      },
      togglePin(id) {
        const node = scene.nodes.get(id);
        if (!node) return false;
        node.pinned = !node.pinned;
        scene.kick();
        wake();
        return node.pinned;
      },
      isPinned(id) {
        return scene.nodes.get(id)?.pinned ?? false;
      },
      focus() {
        canvasRef.current?.focus();
      },
    }),
    [scene, wake],
  );

  // ----- pointer ------------------------------------------------------------

  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const nodeAt = (screen: Point): SceneNode | null => {
    const world = screenToWorld(screen, cameraRef.current, viewportRef.current);
    return scene.pick(world.x, world.y, 6 / cameraRef.current.k);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    const point = localPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.pointers.set(event.pointerId, { ...point, startX: point.x, startY: point.y });

    if (gesture.pointers.size === 1) {
      gesture.moved = false;
      gesture.dragNode = nodeAt(point);
      if (gesture.dragNode) setCursor("grabbing");
    } else if (gesture.pointers.size === 2) {
      // Second finger: this is a pinch, not a node drag.
      gesture.dragNode = null;
      const [a, b] = [...gesture.pointers.values()];
      gesture.pinchDistance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      gesture.moved = true;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    const point = localPoint(event);
    const pointer = gesture.pointers.get(event.pointerId);

    if (!pointer) {
      const hover = nodeAt(point)?.id ?? null;
      if (hover !== viewRef.current.hoverId) {
        viewRef.current = { ...viewRef.current, hoverId: hover };
        setCursor(hover === null ? "default" : "pointer");
        wake();
      }
      return;
    }

    const dx = point.x - pointer.x;
    const dy = point.y - pointer.y;
    pointer.x = point.x;
    pointer.y = point.y;
    if (Math.hypot(point.x - pointer.startX, point.y - pointer.startY) > DRAG_THRESHOLD) gesture.moved = true;

    if (gesture.pointers.size === 2) {
      const [a, b] = [...gesture.pointers.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const middle = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      if (gesture.pinchDistance > 0) {
        followRef.current = false;
        let camera = zoomAt(cameraRef.current, middle, distance / gesture.pinchDistance, viewportRef.current);
        camera = panBy(camera, dx / 2, dy / 2);
        cameraRef.current = camera;
      }
      gesture.pinchDistance = distance;
    } else if (gesture.dragNode && gesture.moved) {
      const node = gesture.dragNode;
      const world = screenToWorld(point, cameraRef.current, viewportRef.current);
      if (!node.pinned) {
        node.pinned = true;
        onPinChange(node.id, true);
      }
      node.x = world.x;
      node.y = world.y;
      node.vx = 0;
      node.vy = 0;
      scene.kick();
    } else if (gesture.moved) {
      followRef.current = false;
      cameraRef.current = panBy(cameraRef.current, dx, dy);
    }
    wake();
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    if (!gesture.pointers.has(event.pointerId)) return;
    gesture.pointers.delete(event.pointerId);
    if (gesture.pointers.size > 0) return;

    if (!gesture.moved && event.type === "pointerup") {
      onSelect(gesture.dragNode?.id ?? null);
    }
    gesture.dragNode = null;
    gesture.pinchDistance = 0;
    setCursor(viewRef.current.hoverId === null ? "default" : "pointer");
    wake();
  };

  const onPointerLeave = () => {
    if (viewRef.current.hoverId !== null) {
      viewRef.current = { ...viewRef.current, hoverId: null };
      wake();
    }
  };

  // ----- keyboard -----------------------------------------------------------

  const moveFocus = (id: number | null) => {
    setFocusId(id);
    setAnnouncement(id === null ? "" : describe(id));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    const direction = ARROWS[event.key];
    const nodes = scene.list();
    if (direction) {
      event.preventDefault();
      if (nodes.length === 0) return;
      const current = focusId === null ? undefined : scene.nodes.get(focusId);
      if (!current) {
        // Start from the heaviest node.
        moveFocus([...nodes].sort((a, b) => b.weight - a.weight)[0]!.id);
        return;
      }
      const next = nearestInDirection(current, nodes.filter((n) => n.id !== current.id), direction);
      if (next) moveFocus(next.id);
      return;
    }
    const centre = { x: viewportRef.current.width / 2, y: viewportRef.current.height / 2 };
    switch (event.key) {
      case "Enter":
      case " ":
        if (focusId !== null) {
          event.preventDefault();
          event.stopPropagation();
          onSelect(focusId);
        }
        break;
      case "Escape":
        onSelect(null);
        moveFocus(null);
        break;
      case "+":
      case "=":
        followRef.current = false;
        cameraRef.current = zoomAt(cameraRef.current, centre, 1.2, viewportRef.current);
        wake();
        break;
      case "-":
        followRef.current = false;
        cameraRef.current = zoomAt(cameraRef.current, centre, 1 / 1.2, viewportRef.current);
        wake();
        break;
      case "0":
        followRef.current = true;
        wake();
        break;
      case "p":
      case "P": {
        const target = focusId ?? selectedId;
        const node = target === null ? undefined : scene.nodes.get(target);
        if (node) {
          node.pinned = !node.pinned;
          onPinChange(node.id, node.pinned);
          setAnnouncement(node.pinned ? `${node.label} 고정됨` : `${node.label} 고정 해제됨`);
          scene.kick();
          wake();
        }
        break;
      }
    }
  };

  // A focused node may disappear (prune, merge).
  const focusGone = focusId !== null && !session.nodes[focusId];
  useEffect(() => {
    if (focusGone) setFocusId(null);
  }, [focusGone]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        style={{ cursor }}
        tabIndex={0}
        role="application"
        aria-label="회의 마인드맵"
        aria-describedby="graph-help"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
        onBlur={() => setFocusId(null)}
      />
      <p id="graph-help" className="visually-hidden">
        방향키로 노드 사이를 이동하고 Enter로 선택합니다. Esc로 선택을 해제하고, 더하기와 빼기로 확대와
        축소, 0으로 화면 맞춤, P로 노드를 고정하거나 해제합니다.
      </p>
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
