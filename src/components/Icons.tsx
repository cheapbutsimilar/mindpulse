// One icon family: 24px view box, 1.5px strokes (DESIGN.md §7).

import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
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
