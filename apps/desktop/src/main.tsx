import React from "react";
import ReactDOM from "react-dom/client";

import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";
import "./vinyl-studio.css";
import "./asset-center-workspace.css";
import "./workstation-shell.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary scopeLabel="OpenTTS Studio">
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
