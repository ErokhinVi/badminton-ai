"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Court } from "@/components/court/Court";
import { Heatmap } from "@/components/court/Heatmap";
import { ProcessSteps, leftText } from "@/components/app/Processing";
import { useShell } from "@/components/app/Shell";
import { COURT, fmt, summary, type Match } from "@/lib/data";
import { useStore } from "@/lib/store";

type Filter = "all" | "doubles" | "singles";

function MiniHeat({ m }: { m: Match }) {
  return <Heatmap match={m} who={["me"]} label={`Где вы стояли в матче «${m.title}»`} />;
}

function MatchCard({ m }: { m: Match }) {
  const s = summary(m);
  const top = m.insights[0];
  return (
    <li className="mcard">
      <div className="mcard__pic"><MiniHeat m={m} /></div>
      <div className="mcard__body">
        <h2 className="mcard__title"><Link href={`/app/match/?id=${m.id}`} className="mcard__link">{m.title}</Link></h2>
        <p className="muted mcard__meta">{fmt.date(m.date)}, {m.format === "doubles" ? "пара" : "одиночка"}</p>
        <p className="mcard__games num" aria-label={`Счет по геймам ${m.games.map((g) => g.join(":")).join(", ")}`}>
          {m.games.map(([a, b], i) => <span key={i} className={a > b ? "mcard__won" : undefined}>{a}:{b}</span>)}
        </p>
        <p className="ink-2 mcard__line"><span className="num mcard__pct">{s.wonPct}%</span> розыгрышей выиграли</p>
        <p className="mcard__insight"><span className="figure">{top.value}</span> {top.text}</p>
      </div>
    </li>
  );
}

function ProcessingCard({ m, progress }: { m: Match; progress: number }) {
  return (
    <li className="mcard mcard--processing">
      <div className="mcard__pic mcard__pic--live"><Court label="Матч обрабатывается" half="us" /><span className="mcard__scan" aria-hidden="true" /></div>
      <div className="mcard__body">
        <h2 className="mcard__title"><Link href={`/app/match/?id=${m.id}`} className="mcard__link">{m.title}</Link></h2>
        <p className="muted mcard__meta">{fmt.date(m.date)}, {m.format === "doubles" ? "пара" : "одиночка"}</p>
        <ProcessSteps progress={progress} />
        <p className="muted num">{leftText(progress)}</p>
      </div>
    </li>
  );
}

export default function Matches() {
  const { matches, progressOf } = useStore();
  const { openUpload } = useShell();
  const [filter, setFilter] = useState<Filter>("all");
  const list = matches.filter((m) => filter === "all" || m.format === filter);

  const month = useMemo(() => {
    const ready = matches.filter((m) => m.status === "ready");
    if (!ready.length) return null;
    const last = new Date(ready[0].date);
    const inMonth = ready.filter((m) => { const d = new Date(m.date); return d.getMonth() === last.getMonth() && d.getFullYear() === last.getFullYear(); });
    const rallies = inMonth.reduce((a, m) => a + m.rallies.length, 0);
    const won = inMonth.reduce((a, m) => a + m.rallies.filter((r) => r.winner === "us").length, 0);
    return { name: fmt.monthIn(ready[0].date), n: inMonth.length, rallies, pct: Math.round((won / Math.max(1, rallies)) * 100) };
  }, [matches]);

  if (!matches.length) {
    return (
      <div className="container empty">
        <div className="empty__pic"><Court label="Телефон за задней линией снимает весь корт">
          <polygon points={`-1,${COURT.width / 2} ${COURT.length + 0.2},-0.35 ${COURT.length + 0.2},${COURT.width + 0.35}`} className="how__fov" />
          <circle cx={-1} cy={COURT.width / 2} r={0.3} className="how__cam" />
        </Court></div>
        <h1>Загрузите первый матч, и здесь появится разбор</h1>
        <button type="button" className="btn btn--primary" onClick={() => openUpload()}>Загрузить матч</button>
      </div>
    );
  }

  return (
    <div className="container page">
      <div className="page__head">
        <div>
          <h1 className="page__title">Матчи</h1>
          {month && <p className="ink-2 num">В {month.name} {month.n} {fmt.plural(month.n, "матч", "матча", "матчей")}, {month.rallies} {fmt.plural(month.rallies, "розыгрыш", "розыгрыша", "розыгрышей")}, выиграли {month.pct}%</p>}
        </div>
        <div className="seg" role="group" aria-label="Формат">
          {([["all", "Все"], ["doubles", "Пары"], ["singles", "Одиночка"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </div>
      <ul className="mgrid">
        {list.map((m) => (m.status === "processing" ? <ProcessingCard key={m.id} m={m} progress={progressOf(m.id)} /> : <MatchCard key={m.id} m={m} />))}
      </ul>
    </div>
  );
}
