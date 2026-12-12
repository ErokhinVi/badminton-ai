"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { RallyReplay } from "@/components/court/RallyReplay";
import { EndZones, Heatmap } from "@/components/court/Heatmap";
import { sampleMatches } from "@/lib/data";

const TABS = [
  { id: "rallies", label: "Розыгрыши", line: "Матч сам делится на розыгрыши, паузы между ними пропадают. Любой розыгрыш можно пересмотреть или отправить партнеру." },
  { id: "stats", label: "Статистика", line: "Где вы стоите, где заканчиваются розыгрыши и как вы с партнером делите корт." },
  { id: "advice", label: "Советы", line: "За каждым советом стоит цифра из матча и розыгрыши, где это видно." },
] as const;

export function Inside() {
  const m = sampleMatches()[0];
  const [tab, setTab] = useState(0);
  const [rallyIdx, setRallyIdx] = useState(0);
  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  const list = m.rallies.filter((r) => r.shots.length >= 6).slice(0, 5);
  const advice = m.insights[1];

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = (tab + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length;
    setTab(next);
    btns.current[next]?.focus();
  };

  return (
    <section className="inside" id="inside" aria-labelledby="inside-title">
      <div className="container">
        <div className="inside__head">
          <h2 id="inside-title">Что внутри разбора</h2>
          <div className="seg" role="tablist" aria-label="Части разбора" onKeyDown={onKey}>
            {TABS.map((t, i) => (
              <button key={t.id} ref={(el) => { btns.current[i] = el; }} type="button" role="tab" id={`tab-${t.id}`} aria-controls={`panel-${t.id}`} aria-selected={tab === i} tabIndex={tab === i ? 0 : -1} onClick={() => setTab(i)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div role="tabpanel" id="panel-rallies" aria-labelledby="tab-rallies" hidden={tab !== 0} className="inside__panel inside__panel--rallies">
          <p className="lead ink-2">{TABS[0].line}</p>
          <div className="inside__rallies">
            <RallyReplay rally={list[rallyIdx]} names={m.names} playing={tab === 0} loop label={`Повтор розыгрыша ${list[rallyIdx].id}`} className="inside__replay" />
            <ul className="rally-list" aria-label="Розыгрыши матча">
              {list.map((r, i) => (
                <li key={r.id}>
                  <button type="button" className="rally-row" aria-pressed={i === rallyIdx} onClick={() => setRallyIdx(i)}>
                    <span className="rally-row__id num">№{r.id}</span>
                    <span className="num">{r.scoreBefore[0]}:{r.scoreBefore[1]}</span>
                    <span className="num">{r.shots.length} ударов</span>
                    <span className={r.winner === "us" ? "rally-row__won" : "muted"}>{r.winner === "us" ? "Выиграли" : "Проиграли"}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div role="tabpanel" id="panel-stats" aria-labelledby="tab-stats" hidden={tab !== 1} className="inside__panel">
          <p className="lead ink-2">{TABS[1].line}</p>
          <div className="inside__stats">
            <figure className="inside__fig">
              <Heatmap match={m} who={["me"]} label="Тепловая карта ваших позиций на своей половине" />
              <figcaption>Где вы стояли весь матч. Сетка справа.</figcaption>
            </figure>
            <figure className="inside__fig">
              <EndZones match={m} label="Где заканчиваются проигранные розыгрыши" />
              <figcaption>Где заканчиваются проигранные розыгрыши</figcaption>
            </figure>
          </div>
        </div>

        <div role="tabpanel" id="panel-advice" aria-labelledby="tab-advice" hidden={tab !== 2} className="inside__panel">
          <p className="lead ink-2">{TABS[2].line}</p>
          <article className="advice-card">
            <p className="advice-card__fact"><span className="figure">{advice.value}</span> {advice.text}</p>
            <p className="ink-2">{advice.detail}</p>
            <div className="advice-card__drill">
              <h3>{advice.drill.name}</h3>
              <p className="ink-2">{advice.drill.how}</p>
              <p className="muted num">{advice.drill.minutes} минут</p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
