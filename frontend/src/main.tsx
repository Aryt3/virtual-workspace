import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@xyflow/react/dist/base.css";
import "./index.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { getToken, setToken } from "./api/client";
import { queryClient } from "./api/hooks";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { LiveProvider } from "./live/useLive";
import { mockEnabled } from "./mock";

// Read ?mock=1 once at startup so the flag survives in-app navigation. Mock mode skips sign-in: it starts as Mara.
if (mockEnabled() && !getToken()?.startsWith("mock:")) setToken("mock:u-mara");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LiveProvider>
        <TooltipProvider delayDuration={300}>
          <BrowserRouter>
            <App />
            <Toaster position="bottom-right" />
          </BrowserRouter>
        </TooltipProvider>
      </LiveProvider>
    </QueryClientProvider>
  </StrictMode>,
);
