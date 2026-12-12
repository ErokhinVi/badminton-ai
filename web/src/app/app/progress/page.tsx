"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";
import { ProgressLine } from "@/components/charts/Charts";
import { useShell } from "@/components/app/Shell";
import { COURT, fmt, summary, type Match } from "@/lib/data";
import { useStore } from "@/lib/store";

type Metric = { id: string; label: string; unit: string; better: "up" | "down"; doublesOnly?: boolean; get: (m: Match) => number };

const backThird = (m: Match) => {
  const lost = m.rallies.filter((r) => r.winner === "them");
  const deep = lost.filter((r) => r.endKind === "in" && r.end[0] >= 0 && r.end[0] < COURT.net / 3);
  return Math.round((deep.length / Math.max(1, lost.length)) * 100);
};

const METRICS: Metric[] = [
  { id: "won", label: "Выигранные розыгрыши", unit: "%", better: "up", get: (m) => summary(m).wonPct },
  { id: "back", label: "Проигрыши в задней трети", unit: "%", better: "down", get: backThird },
  { id: "len", label: "Ударов в розыгрыше", unit: "", better: "up", get: (m) => Math.round(summary(m).avgShots * 10) / 10 },
];

const PERIODS = [
  { id: "month", label: "Месяц", days: 31 },
  { id: "quarter", label: "Три месяца", days: 92 },
  { id: "all", label: "Все время", days: 100000 },
] as const;

export default function Progress() {
  const { matches } = useStore();
  const { openUpload } = useShell();
  const [metric, setMetric] = useState(METRICS[0]);
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["id"]>("quarter");

  const ready = useMemo(() => matches.filter((m) => m.status === "ready").sort((a, b) => a.date.localeCompare(b.date)), [matches]);
  const days = PERIODS.find((p) => p.id === period)!.days;
  const since = Date.now() - days * 864e5;
  const inPeriod = ready.filter((m) => new Date(m.date).getTime() >= since);
  const points = inPeriod.map((m) => ({ date: m.date, value: metric.get(m) }));

  if (ready.length < 3) {
    const left = 3 - ready.length;
    return (
      <div className="container page empty">
        <h1>Нужно хотя бы три матча, чтобы увидеть динамику</h1>
        <p className="ink-2">Осталось загрузить {left} {fmt.plural(left, "матч", "матча", "матчей")}.</p>
        <button type="button" className="btn btn--primary" onClick={() => openUpload()}>Загрузить матч</button>
      </div>
    );
  }

  const [prev, last] = ready.slice(-2);
  const changes = METRICS.map((mt) => {
    const a = mt.get(prev), b = mt.get(last);
    const d = Math.round((b - a) * 10) / 10;
    const good = d === 0 ? null : (d > 0) === (mt.better === "up");
    return { mt, a, b, d, good };
  });

  return (
    <div className="container page">
      <div className="page__head">
        <h1 className="page__title">Прогресс</h1>
        <div className="seg" role="group" aria-label="Период">
          {PERIODS.map((p) => <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>{p.label}</button>)}
        </div>
      </div>

      <section className="panel progress" aria-labelledby="pr-title">
        <div className="progress__head">
          <h2 id="pr-title" className="progress__title">{metric.label}</h2>
          <div className="chips" role="group" aria-label="Что показать">
            {METRICS.map((mt) => <button key={mt.id} type="button" className="chip" aria-pressed={metric.id === mt.id} onClick={() => setMetric(mt)}>{mt.label}</button>)}
          </div>
        </div>
        {points.length >= 2 ? (
          <ProgressLine points={points} label={`${metric.label} по матчам`} unit={metric.unit} />
        ) : (
          <p className="muted">За этот период меньше двух матчей. Выберите период длиннее.</p>
        )}
      </section>

      <section className="changes" aria-labelledby="ch-title">
        <h2 id="ch-title" className="changes__title">С прошлого матча</h2>
        <p className="muted">{fmt.date(prev.date)} и {fmt.date(last.date)}</p>
        <ul className="changes__list">
          {changes.map(({ mt, a, b, d, good }) => (
            <li key={mt.id} className="changes__row">
              <span>{mt.label}</span>
              <span className="num muted">{a.toLocaleString("ru-RU")}{mt.unit} → {b.toLocaleString("ru-RU")}{mt.unit}</span>
              <span className="num changes__delta" data-good={good === null ? "flat" : good}>
                {d > 0 ? <ArrowUp size={16} weight="bold" aria-hidden="true" /> : d < 0 ? <ArrowDown size={16} weight="bold" aria-hidden="true" /> : null}
                {d === 0 ? "без изменений" : `${d > 0 ? "+" : ""}${d.toLocaleString("ru-RU")}${mt.unit}`}
                <span className="sr-only">{good === null ? "" : good ? ", лучше" : ", хуже"}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
