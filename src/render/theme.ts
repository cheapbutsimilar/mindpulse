import type { NodeKind } from "../types";

/** Colours and fonts for the canvas, read from the CSS tokens (DESIGN.md §2). */
export interface Theme {
  bg: string;
  bgDeep: string;
  surface: string;
  sunken: string;
  ink: string;
  muted: string;
  line: string;
  nodeFill: string;
  /** Opacity of the kind colour laid over the node body. */
  nodeTint: number;
  nodeSheen: string;
  nodeShadow: string;
  edge: string;
  edgeStrong: string;
  /** Opacity at the centre of a bloom. */
  bloom: number;
  gridDot: string;
  kind: Record<NodeKind, string>;
  fontUi: string;
  /** Node label size in screen pixels. */
  labelPx: number;
}

/** Sizes of the floating chrome, used to keep the graph clear of it (§4). */
export interface LayoutTokens {
  gap: number;
  barH: number;
  panelW: number;
  detailW: number;
  sheetPeek: number;
}

const KIND_TOKENS: Record<NodeKind, string> = {
  Topic: "--kind-topic",
  Question: "--kind-question",
  Risk: "--kind-risk",
  Action: "--kind-action",
  Decision: "--kind-decision",
};

function reader(element: Element) {
  const style = getComputedStyle(element);
  const text = (name: string) => style.getPropertyValue(name).trim();
  const number = (name: string, fallback: number) => {
    const value = Number.parseFloat(text(name));
    return Number.isFinite(value) ? value : fallback;
  };
  return { text, number };
}

/** The canvas cannot use `var()`, so resolve the tokens once per theme change. */
export function readTheme(element: Element): Theme {
  const { text, number } = reader(element);
  return {
    bg: text("--bg"),
    bgDeep: text("--bg-deep"),
    surface: text("--surface"),
    sunken: text("--sunken"),
    ink: text("--ink"),
    muted: text("--muted"),
    line: text("--line"),
    nodeFill: text("--node-fill"),
    nodeTint: number("--node-tint", 0.12),
    nodeSheen: text("--node-sheen"),
    nodeShadow: text("--node-shadow"),
    edge: text("--edge"),
    edgeStrong: text("--edge-strong"),
    bloom: number("--bloom", 0.3),
    gridDot: text("--grid-dot"),
    kind: {
      Topic: text(KIND_TOKENS.Topic),
      Question: text(KIND_TOKENS.Question),
      Risk: text(KIND_TOKENS.Risk),
      Action: text(KIND_TOKENS.Action),
      Decision: text(KIND_TOKENS.Decision),
    },
    fontUi: text("--font-ui"),
    labelPx: number("--label-px", 12),
  };
}

export function readLayout(element: Element): LayoutTokens {
  const { number } = reader(element);
  return {
    gap: number("--gap", 12),
    barH: number("--bar-h", 48),
    panelW: number("--panel-w", 340),
    detailW: number("--detail-w", 320),
    sheetPeek: number("--sheet-peek", 76),
  };
}

export const KIND_LABEL: Record<NodeKind, string> = {
  Topic: "주제",
  Question: "질문",
  Risk: "우려",
  Action: "할 일",
  Decision: "결정",
};

export const KIND_CSS_VAR: Record<NodeKind, string> = Object.fromEntries(
  Object.entries(KIND_TOKENS).map(([kind, token]) => [kind, `var(${token})`]),
) as Record<NodeKind, string>;

export type ThemeChoice = "auto" | "light" | "dark";

export const THEME_ORDER: readonly ThemeChoice[] = ["auto", "light", "dark"];

export const THEME_LABEL: Record<ThemeChoice, string> = {
  auto: "시스템 설정",
  light: "라이트",
  dark: "다크",
};

export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return THEME_ORDER[(THEME_ORDER.indexOf(choice) + 1) % THEME_ORDER.length]!;
}

const THEME_STORAGE_KEY = "mindpulse.theme";

/** The choice saved by the theme button, or "auto". */
export function storedTheme(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : "auto";
  } catch {
    return "auto";
  }
}

/** Put the choice on `<html data-theme>` (tokens.css reads it) and remember it. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  try {
    if (choice === "auto") window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage can be unavailable (private mode). The choice then lasts for this run.
  }
}
