import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./legacy.css";

/**
 * TRANSITIONAL. Wraps a page ported from the old UI: only inside this element do the old class names
 * (`.panel`, `.btn`, `.card`, ...) mean anything. A rebuilt page does not use it.
 */
export function LegacyPage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("legacy h-full p-6", className)}>{children}</div>;
}
