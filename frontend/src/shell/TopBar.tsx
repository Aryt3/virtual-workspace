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
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background pr-4 pl-2">
      <SidebarTrigger className="text-muted-foreground [&_svg]:stroke-[1.5]" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap text-sm sm:gap-1.5">
          {trail.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <BreadcrumbSeparator className="[&>svg]:stroke-[1.5]" />}
              <BreadcrumbItem className="min-w-0">
                {c.to && i < trail.length - 1 ? (
                  <BreadcrumbLink asChild>
                    <Link to={c.to}>{c.label}</Link>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage className="truncate font-medium">{c.label}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {mockEnabled() && (
        <a href="?mock=0" title="Sample data. Click to leave." className="type-meta rounded-md border border-dashed px-1.5 py-0.5 text-muted-foreground hover:border-border-strong">
          Sample data
        </a>
      )}
      {/* Pages render their actions here with <PageActions>. */}
      <div ref={setActionsEl} className="flex shrink-0 items-center gap-2 empty:hidden" />
      <Button variant="outline" onClick={onAskPa}>
        <Bot strokeWidth={1.5} />
        Ask PA
        <kbd className="type-meta ml-1 text-muted-foreground">{shortcut("J")}</kbd>
      </Button>
    </header>
  );
}
