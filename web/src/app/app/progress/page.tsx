"use client";

import { useState } from "react";
import Link from "next/link";
import { ProgressLine } from "@/components/charts/Charts";
import { useShell } from "@/components/app/Shell";
import { source } from "@/lib/backend";
import { fmt } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { progressPoint } from "@/lib/report";
import { messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";
import type { ProgressPoint } from "@/lib/types";

type Metric = { id: string; label: string; short: string; unit: string; digits: number; get: (p: ProgressPoint) => number | null };

const lost = (p: ProgressPoint) => p.rallies - p.won;
const METRICS: Metric[] = [
  { id: "won", label: "Выигранные розыгрыши", short: "Выиграли", unit: "%", digits: 0, get: (p) => (p.rallies ? fmt.pct(p.won, p.rallies) : null) },
  { id: "len", label: "Средняя длина розыгрыша", short: "Длина", unit: "с", digits: 1, get: (p) => p.avg_len_s },
  { id: "net", label: "Наши ошибки в сетку, доля проигранных", short: "В сетку", unit: "%", digits: 0, get: (p) => (p.net_errors !== null && lost(p) ? fmt.pct(p.net_errors, lost(p)) : null) },
  { id: "out", label: "Наши ауты, доля проигранных", short: "Ауты", unit: "%", digits: 0, get: (p) => (p.out_errors !== null && lost(p) ? fmt.pct(p.out_errors, lost(p)) : null) },
];

const MAX_REPORTS = 12;

async function loadPoints(mode: "api" | "static"): Promise<ProgressPoint[]> {
  const src = source();
  if (mode === "api") {
    const fromServer = await src.progress();
    if (fromServer) return fromServer;
  }
  // ручки нет: считаем сами из готовых отчетов (в демо это примеры)
  const list = await src.listMatches();
  const ready = list
    .filter((m) => m.status === "ready" && (mode === "static" ? m.example : !m.example))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, MAX_REPORTS);
  const reports = await Promise.all(ready.map((m) => src.getMatch(m.id)));
  return reports.map(progressPoint);
}

export default function Progress() {
  const session = useSession();
  const { openUpload } = useShell();
  const [metricId, setMetricId] = useState(METRICS[0].id);
  const canLoad = session.mode === "static" || !!session.user;
  const data = useAsync(() => (canLoad ? loadPoints(session.mode) : Promise.resolve([])), [canLoad, session.mode, session.user?.id], messageOf);

  if (session.mode === "api" && session.status === "ready" && !session.user)
    return (
      <div className="container page empty">
        <h1 className="page__title">Прогресс</h1>
        <p className="ink-2">Динамика считается по вашим матчам. Войдите, чтобы ее увидеть.</p>
        <div><Link href="/login/?next=%2Fapp%2Fprogress%2F" className="btn btn--primary">Войти</Link></div>
      </div>
    );

  if (data.loading && !data.data)
    return (
      <div className="container page" aria-busy="true">
        <div className="skeleton" style={{ blockSize: 56, inlineSize: 260 }} />
        <div className="skeleton" style={{ blockSize: 320 }} />
      </div>
    );

  if (data.error)
    return (
      <div className="container page">
        <h1 className="page__title">Прогресс</h1>
        <div className="notice" role="alert">
          <p>{data.error}</p>
          <button type="button" className="btn btn--quiet btn--sm" onClick={data.reload}>Повторить</button>
        </div>
      </div>
    );

  const points = [...(data.data ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  if (points.length < 2)
    return (
      <div className="container page empty">
        <h1 className="page__title">Прогресс</h1>
        <p className="ink-2">
          Динамику видно, когда разобрано хотя бы два матча. {points.length === 1 ? "Пока готов один." : "Пока нет ни одного."}
        </p>
        {session.mode === "api" && <div><button type="button" className="btn btn--primary" onClick={() => openUpload()}>Загрузить матч</button></div>}
      </div>
    );

  const metric = METRICS.find((m) => m.id === metricId) ?? METRICS[0];
  const series = points.map((p) => ({ key: p.id, date: p.date, value: metric.get(p) })).filter((p): p is { key: string; date: string; value: number } => p.value !== null);
  const show = (v: number | null, mt: Metric) => (v === null ? "нет данных" : `${fmt.num(v, mt.digits)}${mt.unit === "%" ? "%" : ` ${mt.unit}`}`);

  return (
    <div className="container page">
      <div className="page__head">
        <div>
          <h1 className="page__title">Прогресс</h1>
          <p className="ink-2">
            {fmt.count(points.length, "разобранный матч", "разобранных матча", "разобранных матчей")}
            {session.mode === "static" && ", в демо это примеры"}
          </p>
        </div>
      </div>

      <section className="panel progress" aria-labelledby="pr-title">
        <div className="progress__head">
          <h2 id="pr-title" className="progress__title">{metric.label}</h2>
          <div className="chips" role="group" aria-label="Что показать">
            {METRICS.map((mt) => (
              <button key={mt.id} type="button" className="chip" aria-pressed={metric.id === mt.id} onClick={() => setMetricId(mt.id)}>{mt.short}</button>
            ))}
          </div>
        </div>
        {series.length >= 2 ? (
          <ProgressLine points={series} label={`${metric.label} по матчам`} unit={metric.unit} digits={metric.digits} />
        ) : (
          <p className="muted">Для этого показателя пока мало данных.</p>
        )}
      </section>

      <section aria-labelledby="pr-table">
        <h2 id="pr-table" className="progress__title">По матчам</h2>
        <div className="table-wrap">
          <table className="table ptable">
            <thead>
              <tr>
                <th scope="col">Матч</th>
                {METRICS.map((mt) => <th key={mt.id} scope="col" className="num">{mt.short}</th>)}
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    <Link href={`/app/match/?id=${encodeURIComponent(p.id)}`} className="link">{p.title}</Link>
                    <span className="muted table__sub">{fmt.date(p.date)}, {fmt.count(p.rallies, "розыгрыш", "розыгрыша", "розыгрышей")}</span>
                  </th>
                  {METRICS.map((mt) => <td key={mt.id} className="num" data-label={mt.short}>{show(mt.get(p), mt)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
