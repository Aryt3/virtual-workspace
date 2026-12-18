import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { DecisionToaster } from "@/components/app";
import { PageChromeProvider } from "@/components/app/page-chrome";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useMe } from "@/session";
import { AppSidebar } from "./AppSidebar";
import { CommandPalette } from "./CommandPalette";
import { PaChatSheet } from "./PaChatSheet";
import { TopBar } from "./TopBar";
import { useShellLive } from "./useShellLive";

const SIDEBAR_KEY = "vw.sidebar";

/** Sidebar, top bar, and the overlays reachable from anywhere: ⌘K palette, ⌘J PA chat, decision toasts. */
export function AppShell() {
  const me = useMe();
  const { pathname } = useLocation();
  useShellLive(me);

  // The task view needs the width: the sidebar drops to the icon rail there, unless the user opens it again.
  const onTask = pathname.startsWith("/tasks/");
  const [preferred, setPreferred] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== "closed");
  const [onTaskOpen, setOnTaskOpen] = useState(false);
  useEffect(() => setOnTaskOpen(false), [onTask]);
  const open = onTask ? onTaskOpen : preferred;
  const setOpen = (next: boolean) => {
    if (onTask) return setOnTaskOpen(next);
    localStorage.setItem(SIDEBAR_KEY, next ? "open" : "closed");
    setPreferred(next);
  };

  const [palette, setPalette] = useState(false);
  const [pa, setPa] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setPalette((o) => !o);
      } else if (key === "j") {
        e.preventDefault();
        setPa((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <PageChromeProvider>
      <SidebarProvider open={open} onOpenChange={setOpen} className="h-svh min-h-0 overflow-hidden">
        <AppSidebar onSearch={() => setPalette(true)} />
        <SidebarInset className="min-h-0 min-w-0">
          <TopBar onAskPa={() => setPa(true)} />
          {/* SidebarInset is the <main>; this is the one scroll container pages render into. */}
          <div data-slot="page" className="min-h-0 flex-1 overflow-auto">
            <Outlet />
          </div>
        </SidebarInset>
        <CommandPalette open={palette} onOpenChange={setPalette} onAskPa={() => setPa(true)} />
        <PaChatSheet open={pa} onOpenChange={setPa} />
        <DecisionToaster userId={me.id} />
      </SidebarProvider>
    </PageChromeProvider>
  );
}
