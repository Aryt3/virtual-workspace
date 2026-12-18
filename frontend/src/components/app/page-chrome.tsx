import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/*
 * How a page talks to the top bar without knowing about the shell:
 *   useBreadcrumb([{ label: "Board", to: "/board" }, { label: task.title }])
 *   <PageActions><Button>Plan from brief</Button></PageActions>
 * The shell renders the trail and provides the slot; outside the shell (shared page) both are no-ops.
 */

export interface Crumb {
  label: string;
  to?: string; // omit on the last item
}

interface Chrome {
  crumbs: Crumb[] | null;
  setCrumbs(crumbs: Crumb[] | null): void;
  actionsEl: HTMLElement | null;
  setActionsEl(el: HTMLElement | null): void;
}

const ChromeContext = createContext<Chrome | null>(null);

export function PageChromeProvider({ children }: { children: ReactNode }) {
  const [crumbs, setCrumbs] = useState<Crumb[] | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ crumbs, setCrumbs, actionsEl, setActionsEl }), [crumbs, actionsEl]);
  return <ChromeContext.Provider value={value}>{children}</ChromeContext.Provider>;
}

/** For the shell only. */
export function usePageChrome(): Chrome {
  const c = useContext(ChromeContext);
  if (!c) throw new Error("PageChromeProvider missing");
  return c;
}

/** Set the top bar's breadcrumb for as long as this page is mounted. Without it the shell shows the section name. */
export function useBreadcrumb(crumbs: Crumb[]): void {
  const chrome = useContext(ChromeContext);
  const key = JSON.stringify(crumbs);
  const set = chrome?.setCrumbs;
  useEffect(() => {
    if (!set) return;
    set(JSON.parse(key) as Crumb[]);
    return () => set(null);
  }, [key, set]);
}

/** Render children into the top bar's action slot, left of "Ask PA". One primary action, maybe one secondary. */
export function PageActions({ children }: { children: ReactNode }) {
  const chrome = useContext(ChromeContext);
  if (!chrome?.actionsEl) return null;
  return createPortal(children, chrome.actionsEl);
}
