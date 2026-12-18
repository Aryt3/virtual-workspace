import { ViewportPortal } from "@xyflow/react";
import { useEffect, useRef } from "react";
import type { ID } from "@/api/types";
import { NODE_HEIGHT, NODE_WIDTH, type Placed, type TreeModel } from "./tree";

interface BranchProps {
  tree: TreeModel;
  placed: Map<ID, Placed>;
  path: Set<ID>;
  scale: number;
  delegation?: ID | null;
}

/** One stem per parent. Each interval on the vertical rail is painted exactly once,
 * including when a route is traced through the middle of a many-way fork. */
export function Branches({ tree, placed, path, scale, delegation }: BranchProps) {
  const drawing = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!delegation || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Only animate an exit that exists at the instant the live event arrives. Reopening
    // a branch later (or refitting the viewport) must not look like new work.
    const exit = drawing.current?.querySelector<SVGPathElement>(`[data-branch="${CSS.escape(delegation)}"]`);
    exit?.animate(
      [{ strokeDasharray: "4 50", strokeDashoffset: 6, stroke: "var(--brand)" }, { strokeDasharray: "45 0", strokeDashoffset: 0 }],
      { duration: 650, easing: "ease-out" },
    );
  }, [delegation]);
  const mid = (p: Placed) => p.y + NODE_HEIGHT * scale / 2;
  return (
    <ViewportPortal>
      <svg
        ref={drawing}
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
        width="1" height="1" fill="none" strokeLinecap="round" aria-hidden
      >
        {[...placed].map(([parent, point]) => {
          const children = tree.children.get(parent)!.filter((id) => placed.has(id));
          if (!children.length) return null;
          const x = point.x + NODE_WIDTH * scale;
          const y = mid(point);
          const end = placed.get(children[0])!.x;
          const rail = (x + end) / 2 + 4 * scale;
          const selected = children.find((id) => path.has(id));
          const target = selected ? mid(placed.get(selected)!) : y;
          const route = selected ? "var(--brand)" : "var(--connector)";
          const first = mid(placed.get(children[0])!);
          const last = mid(placed.get(children[children.length - 1])!);
          const radius = Math.min(9 * scale, (last - first) / 2);

          return (
            <g key={parent} stroke="var(--connector)" strokeWidth={1.8} opacity={path.size && !selected ? 0.68 : 1}>
              <path d={`M${x + 9 * scale},${y} H${rail}`} stroke={route} vectorEffect="non-scaling-stroke" />
              {[first + radius, last - radius].map((edge, i) => {
                const split = Math.max(Math.min(y, edge), Math.min(Math.max(y, edge), target));
                return (
                  <g key={i}>
                    {split !== y && <path d={`M${rail},${y} V${split}`} stroke={route} vectorEffect="non-scaling-stroke" />}
                    {split !== edge && <path d={`M${rail},${split} V${edge}`} vectorEffect="non-scaling-stroke" />}
                  </g>
                );
              })}
              {children.map((id) => {
                const cy = mid(placed.get(id)!);
                const bend = cy === first ? radius : cy === last ? -radius : 0;
                const d = bend
                  ? `M${rail},${cy + bend} Q${rail},${cy} ${rail + radius},${cy} H${end}`
                  : `M${rail},${cy} H${end}`;
                const active = tree.byId.get(id)?.status === "running" && !path.size;
                return (
                  <path
                    key={id}
                    data-branch={id}
                    d={d}
                    fill="none"
                    stroke={id === selected || active ? "var(--brand)" : "var(--connector)"}
                    strokeWidth={id === selected ? 2.25 : 1.8}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </g>
          );
        })}
      </svg>
    </ViewportPortal>
  );
}
