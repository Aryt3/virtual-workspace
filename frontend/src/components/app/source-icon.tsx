import { Bot, Container, Grip, Layers, Phone, Plug, Sparkles, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const SOURCES: Record<string, { label: string; icon: LucideIcon }> = {
  platform: { label: "Virtual Workspace", icon: Layers },
  docker: { label: "Docker", icon: Container },
  pa: { label: "Personal assistant", icon: Bot },
  dots: { label: "Dots", icon: Grip },
  grok: { label: "Grok", icon: Sparkles },
  phone: { label: "Phone call", icon: Phone },
};
const EXTERNAL = { label: "External", icon: Plug };

export function sourceLabel(source: string): string {
  return (SOURCES[source] ?? EXTERNAL).label;
}

/** Where an agent comes from: one monochrome icon per source, the name in a tooltip. */
export function SourceIcon({ source, className, tooltip = true }: { source: string; className?: string; tooltip?: boolean }) {
  const { label, icon: Icon } = SOURCES[source] ?? EXTERNAL;
  const icon = (
    <span data-slot="source-icon" role="img" aria-label={label} className={cn("inline-flex shrink-0 text-muted-foreground", className)}>
      <Icon className="size-4" strokeWidth={1.5} aria-hidden />
    </span>
  );
  if (!tooltip) return icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{icon}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
