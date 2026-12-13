// Схема корта сверху, стоймя: наша половина снизу, сетка посередине, соперники сверху.
// Рисуем только то, что есть в отчете: места ударов shot.at и падение landing.
import { COURT, courtLines } from "@/lib/geometry";
import { showLanding } from "@/lib/track";
import type { Pt, Rally } from "@/lib/types";

const PAD = 0.6;
/** Корт (x вдоль, y поперек) в координаты схемы: y слева направо, наша задняя линия внизу. */
const toPlan = ([x, y]: Pt): [number, number] => [y, COURT.length - x];

type Props = { rally: Rally | null; t: number; label: string };

export function CourtPlan({ rally, t, label }: Props) {
  const shots = rally ? rally.shots.filter((s) => s.t <= t + 1e-6) : [];
  const landing = rally && rally.landing && showLanding(rally, t) ? toPlan(rally.landing) : null;
  const cross = 0.28;
  return (
    <svg className="plan" viewBox={`${-PAD} ${-PAD} ${COURT.width + PAD * 2} ${COURT.length + PAD * 2}`} role="img" aria-label={label}>
      <rect x={0} y={0} width={COURT.width} height={COURT.length} className="plan__floor" />
      <rect x={0} y={COURT.length - COURT.net} width={COURT.width} height={COURT.net} className="plan__ours" />
      <g className="plan__lines">
        {courtLines().map(([a, b], i) => {
          const [x1, y1] = toPlan(a);
          const [x2, y2] = toPlan(b);
          const net = a[0] === COURT.net && b[0] === COURT.net;
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={net ? "plan__net" : undefined} />;
        })}
      </g>
      {shots.map((s, i) => {
        if (!s.at) return null;
        const [cx, cy] = toPlan(s.at);
        return (
          <g key={i} className="plan__shot" data-hitter={s.hitter ?? "unknown"} data-last={i === shots.length - 1}>
            <circle cx={cx} cy={cy} r={0.24} />
          </g>
        );
      })}
      {landing && (
        <g className="plan__landing">
          <line x1={landing[0] - cross} y1={landing[1] - cross} x2={landing[0] + cross} y2={landing[1] + cross} />
          <line x1={landing[0] - cross} y1={landing[1] + cross} x2={landing[0] + cross} y2={landing[1] - cross} />
        </g>
      )}
    </svg>
  );
}

/** Подписи под схемой: что на ней есть, а чего модель не увидела. */
export function planNotes(rally: Rally | null, t: number): string[] {
  if (!rally) return [];
  const notes: string[] = [];
  const total = rally.shots.length;
  const placed = rally.shots.filter((s) => s.at).length;
  if (!total) notes.push("Удары: не видно");
  else if (placed < total) notes.push(`Удары: ${placed} из ${total} на схеме, остальные не видно`);
  else notes.push(`Удары: ${total}`);
  if (!rally.landing) notes.push("Падение: не видно");
  else if (t < rally.t1) notes.push("Падение покажем в конце розыгрыша");
  else notes.push("Падение: крестик");
  return notes;
}
