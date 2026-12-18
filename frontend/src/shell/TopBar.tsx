import { shortcut } from "@/lib/platform";
import { Bot } from "lucide-react";
import { Fragment } from "react";
import { Link, useLocation } from "react-router-dom";
import { usePageChrome } from "@/components/app/page-chrome";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { mockEnabled } from "@/mock";
import { sectionLabel } from "./nav";

export function TopBar({ onAskPa }: { onAskPa: () => void }) {
  const { crumbs, setActionsEl } = usePageChrome();
  const { pathname } = useLocation();
  const trail = crumbs ?? [{ label: sectionLabel(pathname) }];
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-2 border-b bg-background pr-2 pl-2 sm:pr-4">
      <SidebarTrigger className="text-muted-foreground [&_svg]:stroke-[1.5]" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap text-sm sm:gap-1.5">
          {trail.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <BreadcrumbSeparator className="[&>svg]:stroke-[1.5]" />}
              <BreadcrumbItem className={i === trail.length - 1 ? "min-w-0" : "shrink-0"}>
                {c.to && i < trail.length - 1 ? (
                  <BreadcrumbLink asChild>
                    <Link to={c.to}>{c.label}</Link>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage title={c.label} className="truncate font-medium">{c.label}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {mockEnabled() && (
        <a href="?mock=0" title="Sample data. Click to leave." className="type-meta shrink-0 rounded-md border border-dashed px-1.5 py-0.5 text-muted-foreground hover:border-border-strong @max-[38rem]:hidden">
          Sample data
        </a>
      )}
      {/* Pages render their actions here with <PageActions>. */}
      <div ref={setActionsEl} className="flex shrink-0 items-center gap-2 empty:hidden" />
      <Button variant="outline" aria-label="Ask PA" className="shrink-0 @max-[38rem]:size-8 @max-[38rem]:px-0" onClick={onAskPa}>
        <Bot strokeWidth={1.5} />
        <span className="@max-[38rem]:hidden">Ask PA</span>
        <kbd className="type-meta ml-1 text-muted-foreground @max-[48rem]:hidden">{shortcut("J")}</kbd>
      </Button>
    </header>
  );
}
