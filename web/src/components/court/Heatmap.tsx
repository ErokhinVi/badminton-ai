import { COURT, type Match, type PlayerId } from "@/lib/data";
import { Court } from "./Court";
import { SvgLabel } from "./SvgLabel";

const CELL = 0.5;

export function heatGrid(m: Match, who: PlayerId[]) {
  const cols = Math.ceil(COURT.net / CELL);
  const rows = Math.ceil(COURT.width / CELL);
  const grid = Array.from({ length: cols * rows }, () => 0);
  for (const r of m.rallies)
    for (const s of r.shots)
      for (const pid of who) {
        const p = s.pos[pid];
        if (!p || p[0] < 0 || p[0] >= COURT.net) continue;
        const c = Math.floor(p[0] / CELL);
        const w = Math.min(rows - 1, Math.max(0, Math.floor(p[1] / CELL)));
        grid[w * cols + c]++;
      }
  const max = Math.max(1, ...grid);
  return { cols, rows, grid, max };
}

export function Heatmap({ match, who, label }: { match: Match; who: PlayerId[]; label: string }) {
  const { cols, grid, max } = heatGrid(match, who);
  return (
    <Court half="us" label={label} className="heatmap">
      <g className="heatmap__cells">
        {grid.map((v, i) => {
          if (!v) return null;
          const x = (i % cols) * CELL;
          const y = Math.floor(i / cols) * CELL;
          const k = Math.pow(v / max, 0.8);
          return <rect key={i} x={x + 0.03} y={y + 0.03} width={CELL - 0.06} height={CELL - 0.06} rx={0.08} className="heatmap__cell" style={{ opacity: (0.08 + k * 0.82).toFixed(2) }} />;
        })}
      </g>
    </Court>
  );
}

/** Где заканчиваются проигранные розыгрыши: 3 полосы по глубине и 2 по ширине на нашей половине. */
export function endZones(m: Match) {
  const lost = m.rallies.filter((r) => r.winner === "them" && r.endKind === "in" && r.end[0] >= 0 && r.end[0] < COURT.net);
  const depth = COURT.net / 3;
  const zones = Array.from({ length: 6 }, (_, i) => ({ d: Math.floor(i / 2), side: i % 2, ids: [] as number[] }));
  for (const r of lost) {
    const d = Math.min(2, Math.floor(r.end[0] / depth));
    const side = r.end[1] < COURT.width / 2 ? 0 : 1;
    zones[d * 2 + side].ids.push(r.id);
  }
  return { zones, total: lost.length, depth };
}

export function EndZones({ match, label }: { match: Match; label: string }) {
  const { zones, total, depth } = endZones(match);
  const max = Math.max(1, ...zones.map((z) => z.ids.length));
  return (
    <Court half="us" label={label} dots={false} className="zones">
      {zones.map((z, i) => {
        const share = total ? Math.round((z.ids.length / total) * 100) : 0;
        const x = z.d * depth;
        const y = z.side * (COURT.width / 2);
        return (
          <g key={i}>
            <rect x={x + 0.05} y={y + 0.05} width={depth - 0.1} height={COURT.width / 2 - 0.1} rx={0.12} className="zones__cell" style={{ opacity: (0.06 + (z.ids.length / max) * 0.7).toFixed(2) }} />
            <SvgLabel x={x + depth / 2} y={y + COURT.width / 4} className="zones__label" size={0.036}>{share}%</SvgLabel>
          </g>
        );
      })}
    </Court>
  );
}
