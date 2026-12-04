import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/tokens.css";
import "./styles/app.css";

// `?debug` exposes frame timing on `window.__mindpulse` for measurements.
if (new URLSearchParams(window.location.search).has("debug")) {
  (window as unknown as Record<string, unknown>).__mindpulse = { frames: 0, workMs: 0, nodes: 0 };
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
