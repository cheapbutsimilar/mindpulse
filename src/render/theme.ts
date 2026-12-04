import type { NodeKind } from "../types";

/** Colours and fonts for the canvas, read from the CSS tokens (DESIGN.md §2). */
export interface Theme {
  bg: string;
  surface: string;
  sunken: string;
  ink: string;
  muted: string;
  line: string;
  kind: Record<NodeKind, string>;
  fontUi: string;
}

const KIND_TOKENS: Record<NodeKind, string> = {
  Topic: "--kind-topic",
  Question: "--kind-question",
  Risk: "--kind-risk",
  Action: "--kind-action",
  Decision: "--kind-decision",
};

/** The canvas cannot use `var()`, so resolve the tokens once per theme change. */
export function readTheme(element: Element): Theme {
  const style = getComputedStyle(element);
  const get = (name: string) => style.getPropertyValue(name).trim();
  return {
    bg: get("--bg"),
    surface: get("--surface"),
    sunken: get("--sunken"),
    ink: get("--ink"),
    muted: get("--muted"),
    line: get("--line"),
    kind: {
      Topic: get(KIND_TOKENS.Topic),
      Question: get(KIND_TOKENS.Question),
      Risk: get(KIND_TOKENS.Risk),
      Action: get(KIND_TOKENS.Action),
      Decision: get(KIND_TOKENS.Decision),
    },
    fontUi: get("--font-ui"),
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
