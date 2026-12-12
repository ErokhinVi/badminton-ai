import type { Match } from "@/lib/data";
import { fmt } from "@/lib/data";

/** Длина розыгрышей: выигранные и проигранные, сгруппированные по числу ударов. */
export function RallyLengths({ match }: { match: Match }) {
  const bins = [
    { label: "1-3", from: 1, to: 3 },
    { label: "4-6", from: 4, to: 6 },
    { label: "7-9", from: 7, to: 9 },
    { label: "10-14", from: 10, to: 14 },
    { label: "15+", from: 15, to: 99 },
  ].map((b) => {
    const inBin = match.rallies.filter((r) => r.shots.length >= b.from && r.shots.length <= b.to);
    return { ...b, won: inBin.filter((r) => r.winner === "us").length, lost: inBin.filter((r) => r.winner === "them").length };
  });
  const max = Math.max(1, ...bins.flatMap((b) => [b.won, b.lost]));
  const H = 160;
  const bw = 18;
  const groupW = 72;
  const W = bins.length * groupW;
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H + 40}`} className="chart__svg" role="img" aria-label="Число выигранных и проигранных розыгрышей по длине в ударах">
        {[0, 0.5, 1].map((k) => (
          <line key={k} x1={0} x2={W} y1={H - k * H} y2={H - k * H} className="chart__grid" />
        ))}
        {bins.map((b, i) => {
          const x = i * groupW + (groupW - bw * 2 - 4) / 2;
          const hw = (b.won / max) * H;
          const hl = (b.lost / max) * H;
          return (
            <g key={b.label}>
              <rect x={x} y={H - hw} width={bw} height={hw} rx={2} className="chart__bar chart__bar--quiet" />
              <rect x={x + bw + 4} y={H - hl} width={bw} height={hl} rx={2} className="chart__bar" />
              <text x={x + bw / 2} y={H - hw - 6} textAnchor="middle" className="chart__value">{b.won}</text>
              <text x={x + bw * 1.5 + 4} y={H - hl - 6} textAnchor="middle" className="chart__value">{b.lost}</text>
              <text x={i * groupW + groupW / 2} y={H + 24} textAnchor="middle" className="chart__axis">{b.label}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="legend">
        <span><i className="swatch swatch--quiet" aria-hidden="true" />Выиграли</span>
        <span><i className="swatch" aria-hidden="true" />Проиграли</span>
        <span className="legend__note">ударов в розыгрыше</span>
      </figcaption>
    </figure>
  );
}

/** Доля времени в атакующей расстановке. */
export function FormationBar({ frontBack, label }: { frontBack: number; label: string }) {
  return (
    <figure className="formation">
      <div className="formation__bar" role="img" aria-label={label}>
        <span className="formation__part formation__part--accent" style={{ inlineSize: `${frontBack}%` }} />
        <span className="formation__part" style={{ inlineSize: `${100 - frontBack}%` }} />
      </div>
      <figcaption className="legend">
        <span><i className="swatch" aria-hidden="true" />Один впереди, другой сзади, {frontBack}%</span>
        <span><i className="swatch swatch--quiet" aria-hidden="true" />В линию, {100 - frontBack}%</span>
      </figcaption>
    </figure>
  );
}

/** Ход гейма: разница в счете после каждого розыгрыша. */
export function ScoreFlow({ match }: { match: Match }) {
  return (
    <div className="flow">
      {match.games.map(([a, b], gi) => {
        const rs = match.rallies.filter((r) => r.game === gi + 1);
        let d = 0;
        const pts = [0, ...rs.map((r) => (d += r.winner === "us" ? 1 : -1))];
        const lim = Math.max(4, ...pts.map(Math.abs));
        const W = 200;
        const H = 72;
        const x = (i: number) => (i / (pts.length - 1)) * W;
        const y = (v: number) => H / 2 - (v / lim) * (H / 2 - 4);
        const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
        return (
          <figure key={gi} className="flow__game">
            <figcaption className="flow__head">
              <span>Гейм {gi + 1}</span>
              <span className="num">{a}:{b}</span>
            </figcaption>
            <svg viewBox={`0 0 ${W} ${H}`} className="flow__svg" role="img" aria-label={`Гейм ${gi + 1}, итог ${a}:${b}. Наибольший отрыв ${Math.max(...pts)} в нашу пользу и ${Math.abs(Math.min(...pts))} в пользу соперников.`}>
              <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="chart__grid" />
              <polyline points={line} fill="none" className={a > b ? "flow__line flow__line--won" : "flow__line"} />
            </svg>
          </figure>
        );
      })}
    </div>
  );
}

/** Главный график прогресса: одна линия по матчам. */
export function ProgressLine({ points, label, unit = "%" }: { points: { date: string; value: number }[]; label: string; unit?: string }) {
  const W = 720;
  const H = 260;
  const padL = 40;
  const padB = 36;
  const vals = points.map((p) => p.value);
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 8) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...vals) + 8) / 10) * 10);
  const x = (i: number) => padL + (i / Math.max(1, points.length - 1)) * (W - padL - 24);
  const y = (v: number) => 12 + (1 - (v - lo) / (hi - lo)) * (H - padB - 12);
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart__svg chart__svg--line" role="img" aria-label={label}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="chart__grid" />
          <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="chart__axis">{Math.round(t)}{unit}</text>
        </g>
      ))}
      <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} fill="none" className="chart__line" />
      {points.map((p, i) => (
        <g key={p.date}>
          <circle cx={x(i)} cy={y(p.value)} r={i === points.length - 1 ? 6 : 4} className={i === points.length - 1 ? "chart__point chart__point--last" : "chart__point"} />
          <text x={x(i)} y={y(p.value) - 14} textAnchor="middle" className="chart__value">{p.value.toLocaleString("ru-RU")}{unit}</text>
          <text x={x(i)} y={H - 10} textAnchor="middle" className="chart__axis">{fmt.dateShort(p.date)}</text>
        </g>
      ))}
    </svg>
  );
}
