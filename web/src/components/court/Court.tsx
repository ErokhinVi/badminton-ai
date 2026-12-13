"use client";

import { useId, type ReactNode } from "react";
import { COURT } from "@/lib/geometry";

const { length: L, width: W, net: N, shortService: S, longServiceDoubles: D, sideSingles: SS } = COURT;
const LINE = 0.04; // настоящая ширина линии, 40 мм

type Props = {
  children?: ReactNode;
  className?: string;
  label: string;
  dots?: boolean;
  half?: "us" | "full";
};

/** Корт сверху в метрах: x вдоль корта (0 — наша задняя линия), y поперек. */
export function Court({ children, className, label, dots = true, half = "full" }: Props) {
  const pad = 0.5;
  const vb = half === "us" ? `${-pad} ${-pad} ${N + pad * 2} ${W + pad * 2}` : `${-pad} ${-pad} ${L + pad * 2} ${W + pad * 2}`;
  const pid = `dots${useId().replace(/:/g, "")}`;
  return (
    <svg className={["court", half === "us" && "court--half", className].filter(Boolean).join(" ")} viewBox={vb} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
      <defs>
        <pattern id={pid} width="0.3" height="0.3" patternUnits="userSpaceOnUse">
          <circle cx="0.15" cy="0.15" r="0.022" className="court__dot" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={L} height={W} className="court__floor" />
      {dots && <rect x={0} y={0} width={L} height={W} fill={`url(#${pid})`} />}
      <g className="court__lines" strokeWidth={LINE} fill="none">
        <rect x={0} y={0} width={L} height={W} />
        <line x1={0} y1={SS} x2={L} y2={SS} />
        <line x1={0} y1={W - SS} x2={L} y2={W - SS} />
        <line x1={N - S} y1={0} x2={N - S} y2={W} />
        <line x1={N + S} y1={0} x2={N + S} y2={W} />
        <line x1={D} y1={0} x2={D} y2={W} />
        <line x1={L - D} y1={0} x2={L - D} y2={W} />
        <line x1={0} y1={W / 2} x2={N - S} y2={W / 2} />
        <line x1={N + S} y1={W / 2} x2={L} y2={W / 2} />
      </g>
      <line x1={N} y1={-0.3} x2={N} y2={W + 0.3} className="court__net" strokeWidth={0.07} />
      {children}
    </svg>
  );
}
