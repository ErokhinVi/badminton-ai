import type { ReactNode } from "react";

/**
 * Подпись внутри SVG корта. Корт нарисован в метрах, поэтому текст задаем
 * в обычных пикселях и масштабируем: так у текста честный размер шрифта.
 */
export function SvgLabel({ x, y, children, className, size = 0.032 }: { x: number; y: number; children: ReactNode; className?: string; size?: number }) {
  return (
    <text transform={`translate(${x} ${y}) scale(${size})`} textAnchor="middle" dominantBaseline="central" className={className}>
      {children}
    </text>
  );
}
