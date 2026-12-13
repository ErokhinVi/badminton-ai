"use client";

import { useEffect, useRef, useState } from "react";
import { fmt } from "@/lib/format";

/** Главный график прогресса: одна линия по матчам. */
export function ProgressLine({ points, label, unit = "%", digits = 0 }: { points: { key: string; date: string; value: number }[]; label: string; unit?: string; digits?: number }) {
  // ширину берем с экрана, чтобы подписи оставались 12 пикселей и на телефоне
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(280, Math.round(el.getBoundingClientRect().width)) || 720));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const W = w;
  const H = W < 520 ? 220 : 260;
  const padL = 48;
  const padB = 36;
  const vals = points.map((p) => p.value);
  const { lo, hi, ticks } = axis(Math.min(...vals), Math.max(...vals), unit, digits);
  const x = (i: number) => padL + 32 + (points.length === 1 ? 0.5 : i / (points.length - 1)) * (W - padL - 64); // отступ от подписей шкалы
  const y = (v: number) => 16 + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (H - padB - 16);
  const show = (v: number) => `${fmt.num(v, digits)}${unit === "%" ? "%" : ` ${unit}`}`;
  return (
    <div ref={ref} className="chart__box">
    <svg viewBox={`0 0 ${W} ${H}`} className="chart__svg chart__svg--line" role="img" aria-label={label}>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="chart__grid" />
          <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="chart__axis">{show(t)}</text>
        </g>
      ))}
      <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} fill="none" className="chart__line" />
      {points.map((p, i) => (
        <g key={p.key}>
          <circle cx={x(i)} cy={y(p.value)} r={i === points.length - 1 ? 6 : 4} className={i === points.length - 1 ? "chart__point chart__point--last" : "chart__point"} />
          <text x={x(i)} y={y(p.value) - 14} textAnchor="middle" className="chart__value">{show(p.value)}</text>
          <text x={x(i)} y={H - 10} textAnchor="middle" className="chart__axis">{fmt.dateShort(p.date)}</text>
        </g>
      ))}
    </svg>
    </div>
  );
}

/** Шкала с круглым шагом. Для процентов не уже 10 пунктов, чтобы разница в 1% не выглядела обрывом. */
export function axis(min: number, max: number, unit: string, digits: number) {
  const pct = unit === "%";
  const floor = pct ? 10 : Math.max(4 * 10 ** -digits, Math.abs(max) * 0.2);
  const span = Math.max(max - min, floor);
  const raw = span / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(10 ** -digits, [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? 10 * mag);
  let lo = Math.floor((min - (span - (max - min)) / 2) / step) * step;
  let hi = Math.ceil((max + (span - (max - min)) / 2) / step) * step;
  if (lo < 0) { hi -= lo; lo = 0; }
  if (pct && hi > 100) { lo = Math.max(0, lo - (hi - 100)); hi = 100; }
  if (hi - lo < step) hi = lo + step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(6));
  return { lo, hi, ticks };
}
