// One icon family: 24px view box, 1.5px strokes (DESIGN.md §8).

import type { ReactNode } from "react";
import { GLYPH_STROKE, KIND_GLYPH } from "../render/glyphs";
import { KIND_CSS_VAR } from "../render/theme";
import type { EdgeKind, NodeKind } from "../types";

function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = () => (
  <Icon>
    <path d="M8 5.5v13l10.5-6.5z" />
  </Icon>
);

export const PauseIcon = () => (
  <Icon>
    <path d="M8.5 5.5v13M15.5 5.5v13" />
  </Icon>
);

export const RestartIcon = () => (
  <Icon>
    <path d="M5 12a7 7 0 1 0 2.3-5.2" />
    <path d="M5 4.5v4h4" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6" />
    <path d="m15.5 15.5 4 4" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />
  </Icon>
);

export const PinIcon = () => (
  <Icon>
    <path d="M9 4.5h6l-1 5.5 3 3H7l3-3z" />
    <path d="M12 13v6.5" />
  </Icon>
);

export const FitIcon = () => (
  <Icon>
    <path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15" />
  </Icon>
);

export const ChevronIcon = () => (
  <Icon>
    <path d="m6.5 14.5 5.5-5 5.5 5" />
  </Icon>
);

/** A small arrow at the end of a row that leads somewhere. */
export const GoIcon = () => (
  <Icon size={16}>
    <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />
  </Icon>
);

/** A window with a side panel: opens and closes the transcript. */
export const PanelIcon = () => (
  <Icon>
    <rect x="4" y="5" width="16" height="14" rx="2.5" />
    <path d="M9.5 5v14" />
  </Icon>
);

export const SunIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="3.5" />
    <path d="M12 4v1.5M12 18.5V20M4 12h1.5M18.5 12H20M6.3 6.3l1.1 1.1M16.6 16.6l1.1 1.1M6.3 17.7l1.1-1.1M16.6 7.4l1.1-1.1" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon>
    <path d="M19 14.2A7.5 7.5 0 0 1 9.8 5a7.5 7.5 0 1 0 9.2 9.2z" />
  </Icon>
);

/** Half light, half dark: follow the system. */
export const AutoThemeIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="7.5" />
    <path d="M12 4.5v15M12 8l5.6-1.4M12 12h7.5M12 16l5.6 1.4" />
  </Icon>
);

/** The mark of a node kind. The canvas draws the same path inside the node. */
export function KindGlyph({ kind, size = 16 }: { kind: NodeKind; size?: number }) {
  const glyph = KIND_GLYPH[kind];
  return (
    <svg
      className="icon"
      viewBox="5 5 14 14"
      width={size}
      height={size}
      fill={glyph.filled ? "currentColor" : "none"}
      stroke={glyph.filled ? "none" : "currentColor"}
      strokeWidth={GLYPH_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={glyph.d} />
    </svg>
  );
}

/** Kind colour, glyph and ring together. Always shown next to the kind's name. */
export function KindBadge({ kind, large = false }: { kind: NodeKind; large?: boolean }) {
  return (
    <span
      className={large ? "kind-badge kind-badge-large" : "kind-badge"}
      style={{ color: KIND_CSS_VAR[kind] }}
      aria-hidden="true"
    >
      <KindGlyph kind={kind} size={large ? 18 : 12} />
    </span>
  );
}

/** A short piece of an edge, drawn the way the canvas draws that kind. */
export function EdgeSample({ kind }: { kind: EdgeKind }) {
  return (
    <svg className={`edge-sample edge-sample-${kind.toLowerCase()}`} viewBox="0 0 24 10" width="24" height="10" aria-hidden="true">
      <path d="M1.5 8Q12 0 22.5 8" fill="none" strokeLinecap="round" />
    </svg>
  );
}
