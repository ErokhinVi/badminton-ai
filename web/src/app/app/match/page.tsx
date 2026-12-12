"use client";

import { Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, DownloadSimple, Pause, Play, ShareNetwork, SkipBack, SkipForward, X } from "@phosphor-icons/react";
import { RallyReplay } from "@/components/court/RallyReplay";
import { EndZones, Heatmap } from "@/components/court/Heatmap";
import { FormationBar, RallyLengths, ScoreFlow } from "@/components/charts/Charts";
import { ProcessSteps, leftText } from "@/components/app/Processing";
import { useShell } from "@/components/app/Shell";
import { SHOT_NAMES, fmt, summary, type Insight, type Match, type PlayerId, type Rally } from "@/lib/data";
import { useStore } from "@/lib/store";

const TABS = [
  { id: "rallies", label: "Розыгрыши" },
  { id: "stats", label: "Статистика" },
  { id: "advice", label: "Советы" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const FILTERS = [
  { id: "all", label: "Все", test: () => true },
  { id: "won", label: "Выиграли", test: (r: Rally) => r.winner === "us" },
  { id: "lost", label: "Проиграли", test: (r: Rally) => r.winner === "them" },
  { id: "long", label: "Длинные", test: (r: Rally) => r.shots.length >= 15 },
  { id: "serve", label: "Мои подачи", test: (r: Rally) => r.shots[0]?.hitter === "me" },
] as const;

const LONG = 15;

function Header({ m }: { m: Match }) {
  const s = summary(m);
  return (
    <header className="report__head">
      <Link href="/app/" className="back"><ArrowLeft size={18} aria-hidden="true" /> Все матчи</Link>
      <div className="report__top">
        <div>
          <h1 className="report__title">{m.title}</h1>
          <p className="muted num">{fmt.date(m.date)}, {m.format === "doubles" ? "пара" : "одиночка"}, {m.minutes} {fmt.plural(m.minutes, "минута", "минуты", "минут")}</p>
        </div>
        <div className="report__games" aria-label={`${s.matchWon ? "Победа" : "Поражение"}, счет по геймам ${m.games.map((g) => g.join(":")).join(", ")}`}>
          {m.games.map(([a, b], i) => (
            <div key={i} className="report__game" data-won={a > b}>
              <span className="muted report__gno">Гейм {i + 1}</span>
              <span className="figure num">{a}:{b}</span>
            </div>
          ))}
          <span className={s.matchWon ? "report__result report__result--won" : "report__result"}>{s.matchWon ? "Победа" : "Поражение"}</span>
        </div>
      </div>
      <dl className="report__stats">
        <div><dt>Розыгрышей</dt><dd className="num">{s.rallies}</dd></div>
        <div><dt>Выиграли</dt><dd className="num">{s.wonPct}%</dd></div>
        <div><dt>Ударов в розыгрыше</dt><dd className="num">{fmt.num(s.avgShots)}</dd></div>
      </dl>
    </header>
  );
}

function Insights({ m, onOpen }: { m: Match; onOpen: (i: Insight) => void }) {
  return (
    <section aria-labelledby="ins-title" className="report__insights">
      <h2 id="ins-title" className="sr-only">Три главных вывода</h2>
      <ol className="insights">
        {m.insights.map((i, k) => (
          <li key={i.key} className={k === 0 ? "insight insight--lead" : "insight"}>
            <p><span className="figure insight__value">{i.value}</span> <span className="insight__text">{i.text}</span></p>
            <button type="button" className="link num" onClick={() => onOpen(i)}>{i.rallyIds.length} {fmt.plural(i.rallyIds.length, "розыгрыш", "розыгрыша", "розыгрышей")}</button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RalliesPanel({ m, filter, setFilter }: { m: Match; filter: string; setFilter: (f: string) => void }) {
  const { toast } = useShell();
  const insight = m.insights.find((i) => i.key === filter);
  const list = useMemo(() => {
    if (insight) { const ids = new Set(insight.rallyIds); return m.rallies.filter((r) => ids.has(r.id)); }
    const f = FILTERS.find((x) => x.id === filter) ?? FILTERS[0];
    return m.rallies.filter(f.test);
  }, [m, filter, insight]);
  const [sel, setSel] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [shot, setShot] = useState(0);
  const [shown, setShown] = useState(30);
  useEffect(() => { setSel(0); setShot(0); setShown(30); }, [filter]);
  const rally = list[Math.min(sel, list.length - 1)];
  const go = (d: number) => { setSel((s) => (s + d + list.length) % list.length); setShot(0); setPlaying(true); };

  return (
    <div className="rallies">
      <div className="rallies__player">
        {rally ? (
          <>
            <div className="player">
              <RallyReplay key={`${rally.id}-${filter}`} rally={rally} names={m.names} playing={playing} speed={speed} label={`Розыгрыш ${rally.id} на схеме корта`} onShot={setShot} onEnd={() => window.setTimeout(() => go(1), 1200)} className="player__court" />
              <p className="player__note muted">В прототипе вместо видео схема корта сверху</p>
            </div>
            <div className="player__bar">
              <div className="player__controls">
                <button type="button" className="btn btn--quiet btn--icon" onClick={() => go(-1)} aria-label="Предыдущий розыгрыш"><SkipBack size={18} weight="fill" /></button>
                <button type="button" className="btn btn--primary btn--icon player__play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Пауза" : "Смотреть"}>{playing ? <Pause size={20} weight="fill" /> : <Play size={20} weight="fill" />}</button>
                <button type="button" className="btn btn--quiet btn--icon" onClick={() => go(1)} aria-label="Следующий розыгрыш"><SkipForward size={18} weight="fill" /></button>
                <button type="button" className="btn btn--quiet btn--sm num" onClick={() => setSpeed((s) => (s === 1 ? 0.5 : 1))} aria-label={`Скорость ${speed === 1 ? "обычная" : "половина"}`}>{speed === 1 ? "1×" : "0,5×"}</button>
              </div>
              <div className="player__controls">
                <button type="button" className="btn btn--quiet btn--sm" onClick={() => toast("Клип готовится, пришлем ссылку")}><DownloadSimple size={18} aria-hidden="true" /> Скачать клип</button>
                <button type="button" className="btn btn--quiet btn--sm" onClick={() => toast("Ссылка на розыгрыш скопирована")}><ShareNetwork size={18} aria-hidden="true" /> Поделиться</button>
              </div>
            </div>
            <ol className="shots" aria-label={`Удары розыгрыша ${rally.id}`}>
              {rally.shots.map((s, i) => (
                <li key={i} className="shots__item" data-now={i === shot} data-me={s.hitter === "me"}>
                  <span className="num muted">{i + 1}</span> {m.names[s.hitter] || "Соперник"}, {SHOT_NAMES[s.type]}
                </li>
              ))}
            </ol>
          </>
        ) : <p className="muted">Таких розыгрышей в матче нет.</p>}
      </div>

      <div className="rallies__list">
        {insight ? (
          <div className="filter-note">
            <p>Розыгрыши из вывода: <span className="figure">{insight.value}</span> {insight.text}</p>
            <button type="button" className="btn btn--quiet btn--icon" onClick={() => setFilter("all")} aria-label="Показать все розыгрыши"><X size={16} weight="bold" /></button>
          </div>
        ) : (
          <div className="chips" role="group" aria-label="Фильтр розыгрышей">
            {FILTERS.map((f) => <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
          </div>
        )}
        <p className="muted num rallies__count">{list.length} {fmt.plural(list.length, "розыгрыш", "розыгрыша", "розыгрышей")}</p>
        <ul className="rally-list rally-list--scroll">
          {list.slice(0, shown).map((r, i) => (
            <li key={r.id}>
              <button type="button" className="rally-row rally-row--full" aria-pressed={rally?.id === r.id} onClick={() => { setSel(i); setShot(0); setPlaying(true); }}>
                <span className="rally-row__id num">{r.id}</span>
                <span className="num">{r.scoreBefore[0]}:{r.scoreBefore[1]}</span>
                <span className="num">{r.shots.length} уд., {Math.round(r.duration)} с{r.shots.length >= LONG && <span className="badge">длинный</span>}</span>
                <span className={r.winner === "us" ? "rally-row__won" : "muted"}>{r.winner === "us" ? "Выиграли" : "Проиграли"}</span>
              </button>
            </li>
          ))}
        </ul>
        {list.length > shown && <button type="button" className="btn btn--quiet btn--sm more" onClick={() => setShown((n) => n + 30)}>Показать еще {Math.min(30, list.length - shown)}</button>}
      </div>
    </div>
  );
}

function formationShare(m: Match) {
  let fb = 0;
  let n = 0;
  for (const r of m.rallies) for (const s of r.shots) {
    const a = s.pos.me, b = s.pos.partner;
    if (!a || !b) continue;
    n++;
    if (Math.abs(a[0] - b[0]) > 1.6) fb++;
  }
  return n ? fb / n : 0;
}

function StatsPanel({ m }: { m: Match }) {
  const [who, setWho] = useState<"me" | "partner" | "pair">("me");
  const ids: PlayerId[] = who === "pair" ? ["me", "partner"] : [who];
  const onServe = m.rallies.filter((r) => r.server === "us");
  const onRec = m.rallies.filter((r) => r.server === "them");
  const p = (xs: Rally[]) => Math.round((xs.filter((r) => r.winner === "us").length / Math.max(1, xs.length)) * 100);
  const fb = formationShare(m);
  return (
    <div className="stats">
      <section className="panel stat" aria-labelledby="st-heat">
        <div className="stat__head">
          <h3 id="st-heat">Где вы стояли</h3>
          {m.format === "doubles" && (
            <div className="seg seg--sm" role="group" aria-label="Чьи позиции">
              {([["me", "Вы"], ["partner", m.names.partner], ["pair", "Пара"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)}>{l}</button>)}
            </div>
          )}
        </div>
        <Heatmap match={m} who={ids} label="Тепловая карта позиций на своей половине, сетка справа" />
        <p className="muted stat__note">Своя половина корта, сетка справа</p>
      </section>
      <section className="panel stat" aria-labelledby="st-end">
        <h3 id="st-end">Где заканчиваются проигранные розыгрыши</h3>
        <EndZones match={m} label="Доля проигранных розыгрышей по зонам своей половины" />
        <p className="muted stat__note">Три зоны по глубине, сетка справа</p>
      </section>
      <section className="panel stat" aria-labelledby="st-len">
        <h3 id="st-len">Длина розыгрышей</h3>
        <RallyLengths match={m} />
      </section>
      <section className="panel stat" aria-labelledby="st-serve">
        <h3 id="st-serve">Подача и прием</h3>
        <dl className="duo">
          <div><dt>На своей подаче</dt><dd className="figure num">{p(onServe)}%</dd><dd className="muted num">{onServe.length} {fmt.plural(onServe.length, "розыгрыш", "розыгрыша", "розыгрышей")}</dd></div>
          <div><dt>На приеме</dt><dd className="figure num">{p(onRec)}%</dd><dd className="muted num">{onRec.length} {fmt.plural(onRec.length, "розыгрыш", "розыгрыша", "розыгрышей")}</dd></div>
        </dl>
        <p className="muted stat__note">Доля выигранных розыгрышей</p>
        {m.format === "doubles" && (
          <div className="stat__sub">
            <h3>Расстановка в паре</h3>
            <FormationBar frontBack={Math.round(fb * 100)} label={`Один впереди, другой сзади ${Math.round(fb * 100)}% времени`} />
          </div>
        )}
      </section>
      <section className="panel stat stat--wide" aria-labelledby="st-flow">
        <h3 id="st-flow">Ход матча</h3>
        <ScoreFlow match={m} />
      </section>
    </div>
  );
}

function AdvicePanel({ m, onOpen }: { m: Match; onOpen: (i: Insight) => void }) {
  return (
    <div className="advice">
      {m.insights.map((i) => (
        <article key={i.key} className="advice-card">
          <p className="advice-card__fact"><span className="figure">{i.value}</span> {i.text}</p>
          <p className="ink-2">{i.detail}</p>
          <div className="advice-card__drill">
            <h3>{i.drill.name}</h3>
            <p className="ink-2">{i.drill.how}</p>
            <p className="muted num">{i.drill.minutes} минут</p>
          </div>
          <div><button type="button" className="btn btn--quiet btn--sm" onClick={() => onOpen(i)}><Play size={16} weight="fill" aria-hidden="true" /> Показать в видео</button></div>
        </article>
      ))}
      <p className="muted advice__foot">Советы собраны из измеренных событий вашего матча.</p>
    </div>
  );
}

function Report() {
  const params = useSearchParams();
  const router = useRouter();
  const { matches, progressOf, ready } = useStore();
  const id = params.get("id") ?? "";
  const m = matches.find((x) => x.id === id);
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "rallies") as Tab;
  const filter = params.get("filter") ?? "all";
  const tabsRef = useRef<HTMLDivElement>(null);

  const setQuery = (next: { tab?: Tab; filter?: string }) => {
    const q = new URLSearchParams({ id, tab: next.tab ?? tab, filter: next.filter ?? filter });
    router.replace(`/app/match/?${q.toString()}`, { scroll: false });
  };
  const openInsight = (i: Insight) => {
    setQuery({ tab: "rallies", filter: i.key });
    tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const k = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(k + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length].id;
    setQuery({ tab: next });
    (document.getElementById(`tab-${next}`) as HTMLButtonElement | null)?.focus();
  };

  if (!ready) return <div className="container page"><div className="skeleton" style={{ blockSize: 320 }} /></div>;
  if (!m) return (
    <div className="container page empty">
      <h1>Матч не найден</h1>
      <p className="ink-2">Возможно, ссылка старая или матч удален.</p>
      <Link href="/app/" className="btn btn--primary">Все матчи</Link>
    </div>
  );

  if (m.status === "processing") {
    const pr = progressOf(m.id);
    return (
      <div className="container page">
        <Link href="/app/" className="back"><ArrowLeft size={18} aria-hidden="true" /> Все матчи</Link>
        <div className="processing panel">
          <h1 className="report__title">{m.title}</h1>
          <p className="ink-2">Разбираем матч. {leftText(pr)}.</p>
          <ProcessSteps progress={pr} />
          <p className="muted">Можно закрыть вкладку, мы пришлем письмо, когда разбор будет готов.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="container page report">
      <Header m={m} />
      <Insights m={m} onOpen={openInsight} />
      <div className="report__tabs" ref={tabsRef}>
        <div className="seg" role="tablist" aria-label="Части разбора" onKeyDown={onKey}>
          {TABS.map((t) => (
            <button key={t.id} id={`tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setQuery({ tab: t.id })}>{t.label}</button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="report__panel">
        {tab === "rallies" && <RalliesPanel m={m} filter={filter} setFilter={(f) => setQuery({ filter: f })} />}
        {tab === "stats" && <StatsPanel m={m} />}
        {tab === "advice" && <AdvicePanel m={m} onOpen={openInsight} />}
      </div>
    </div>
  );
}

export default function MatchPage() {
  return (
    <Suspense fallback={<div className="container page"><div className="skeleton" style={{ blockSize: 320 }} /></div>}>
      <Report />
    </Suspense>
  );
}
