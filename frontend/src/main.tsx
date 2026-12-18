import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@xyflow/react/dist/base.css";
import "./styles.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { queryClient } from "./api/hooks";
import { LiveProvider } from "./live/useLive";
import { mockEnabled } from "./mock";

mockEnabled(); // read ?mock=1 once at startup so the flag survives in-app navigation
if (mockEnabled() && !localStorage.getItem("workbench.userId")) localStorage.setItem("workbench.userId", "u-mara");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LiveProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </LiveProvider>
    </QueryClientProvider>
  </StrictMode>,
);
