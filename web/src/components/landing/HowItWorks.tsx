"use client";

import { useEffect, useRef, useState } from "react";
import { DeviceMobileCamera, FileVideo } from "@phosphor-icons/react";
import { Court } from "@/components/court/Court";
import { SvgLabel } from "@/components/court/SvgLabel";
import { COURT, fmt, sampleMatches, summary } from "@/lib/data";

const STEPS = [
  { title: "Поставьте телефон", text: "Штатив за задней линией по центру, высота полтора-два метра. Весь корт в кадре." },
  { title: "Загрузите видео", text: "Обычным файлом с телефона или компьютера. На первом кадре отметьте себя, в паре еще партнера." },
  { title: "Откройте разбор", text: "Матч появится в списке, когда разбор будет готов. Начните с трех главных выводов." },
];

function SetupView() {
  // телефон за нашей задней линией, угол обзора накрывает весь корт
  const cam: [number, number] = [-1, COURT.width / 2];
  return (
    <div className="how__view-inner">
      <Court label="Схема: телефон на штативе за задней линией, весь корт в кадре">
        <polygon points={`${cam[0]},${cam[1]} ${COURT.length + 0.2},-0.35 ${COURT.length + 0.2},${COURT.width + 0.35}`} className="how__fov" />
        <circle cx={cam[0]} cy={cam[1]} r={0.32} className="how__cam" />
        <SvgLabel x={2.6} y={COURT.width + 0.25} className="how__note" size={0.03}>1,5-2 м над полом</SvgLabel>
      </Court>
      <p className="how__view-caption"><DeviceMobileCamera size={20} aria-hidden="true" /> Горизонтально, 1080p, 60 кадров в секунду, если телефон умеет</p>
    </div>
  );
}

function UploadView() {
  return (
    <div className="how__view-inner how__upload">
      <div className="how__file">
        <FileVideo size={28} aria-hidden="true" />
        <div>
          <p className="how__file-name">match_10_dec.mov</p>
          <p className="muted num">3,2 ГБ, 64 минуты</p>
        </div>
      </div>
      <div className="how__bar" role="img" aria-label="Загружено 72 процента"><span /></div>
      <div className="how__frame">
        <Court label="Первый кадр: отметьте себя и партнера">
          {[
            { at: [2.2, 1.9], who: "Я", ours: true, me: true },
            { at: [4.6, 4.1], who: "Д", ours: true },
            { at: [9.1, 2.3], who: "С" },
            { at: [11.3, 4.4], who: "С" },
          ].map((p, i) => (
            <g key={i} transform={`translate(${p.at[0]} ${p.at[1]})`} className={p.me ? "replay__player--me" : p.ours ? "replay__player--partner" : ""}>
              <circle r={0.42} className={p.ours ? "replay__body replay__body--ours" : "replay__body"} strokeWidth={0.05} />
              <SvgLabel x={0} y={0} className="replay__initial" size={0.03}>{p.who}</SvgLabel>
            </g>
          ))}
        </Court>
      </div>
    </div>
  );
}

function ReportView() {
  const m = sampleMatches()[0];
  const s = summary(m);
  return (
    <div className="how__view-inner how__report">
      <p className="muted">{m.title}</p>
      <div className="how__games">
        {m.games.map(([a, b], i) => (
          <span key={i} className={a > b ? "figure" : "figure muted"}>{a}:{b}</span>
        ))}
      </div>
      <dl className="how__stats">
        <div><dt>Розыгрышей</dt><dd className="num">{s.rallies}</dd></div>
        <div><dt>Выиграли</dt><dd className="num">{s.wonPct}%</dd></div>
        <div><dt>Ударов в среднем</dt><dd className="num">{fmt.num(s.avgShots)}</dd></div>
      </dl>
      <ol className="how__insights">
        {m.insights.map((i) => (
          <li key={i.key}><span className="figure">{i.value}</span> {i.text}</li>
        ))}
      </ol>
    </div>
  );
}

export function HowItWorks() {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    refs.current.forEach((el) => el && io.observe(el));
    document.documentElement.classList.add("js");
    return () => io.disconnect();
  }, []);

  const views = [<SetupView key="a" />, <UploadView key="b" />, <ReportView key="c" />];
  return (
    <section className="how" id="how" aria-labelledby="how-title">
      <div className="container how__grid">
        <div className="how__sticky">
          <div className="how__view" aria-live="polite">
            {views.map((v, i) => (
              <div key={i} className="how__state" data-active={i === active} aria-hidden={i !== active}>
                {v}
              </div>
            ))}
          </div>
        </div>
        <div className="how__text">
          <h2 id="how-title">Три шага от корта до разбора</h2>
          <ol className="how__steps">
            {STEPS.map((s, i) => (
              <li key={s.title} data-i={i} ref={(el) => { refs.current[i] = el; }} data-active={i === active}>
                <h3>{s.title}</h3>
                <p className="ink-2">{s.text}</p>
                <div className="how__inline">{views[i]}</div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
