import { cn } from "@/lib/utils";

/** The Virtual Workspace mark: "VW" drawn as one zigzag stroke on the brand colour. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={cn("size-6 shrink-0", className)} role="img" aria-label="Virtual Workspace">
      <rect x="16" y="16" width="480" height="480" rx="112" fill="#4f46e5" />
      <polyline
        points="96,176 160,336 224,176 288,336 352,176 416,336"
        fill="none"
        stroke="#ffffff"
        strokeWidth="44"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
