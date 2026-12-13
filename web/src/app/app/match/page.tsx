"use client";

import { Suspense, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, X } from "@phosphor-icons/react";
import { Games, matchMeta } from "@/components/app/MatchCard";
import { MatchStatus, isBusy } from "@/components/app/Processing";
import { useShell } from "@/components/app/Shell";
import { AdvicePanel } from "@/components/report/AdvicePanel";
import { StatsPanel } from "@/components/report/StatsPanel";
import { Workspace, type PlayRequest } from "@/components/report/Workspace";
import { source } from "@/lib/backend";
import { fmt } from "@/lib/format";
import { useAsync, usePoll } from "@/lib/hooks";
import { filterRallies, matchFacts, RALLY_FILTERS, reportNotes } from "@/lib/report";
import { messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";
import type { Insight, MatchReport } from "@/lib/types";

const TABS = [
  { id: "rallies", label: "Розыгрыши" },
  { id: "stats", label: "Статистика" },
  { id: "advice", label: "Советы" },
] as const;
type Tab = (typeof TABS)[number]["id"];

function Header({ m }: { m: MatchReport }) {
  const f = matchFacts(m);
  const notes = reportNotes(m);
  const totalMin = m.coverage ? Math.round(m.coverage.total_s / 60) : null;
  return (
    <header className="report__head">
      <Link href="/app/" className="back"><ArrowLeft size={18} aria-hidden="true" /> Все матчи</Link>
      <div className="report__top">
        <div className="report__name">
          <h1 className="report__title">{m.title}</h1>
          <p className="muted">
            {matchMeta(m)}
            {m.example && <span className="tag">Пример</span>}
          </p>
        </div>
        <div className="report__score">
          <Games games={m.games} size="lg" />
          {m.won !== null && <span className="report__result" data-won={m.won}>{m.won ? "Победа" : "Поражение"}</span>}
        </div>
      </div>
      <dl className="facts">
        <div><dt>Розыгрышей</dt><dd className="num">{f.rallies}</dd></div>
        <div>
          <dt>Выиграли</dt>
          <dd className="num">{f.known ? `${fmt.pct(f.won, f.known)}%` : "нет данных"}</dd>
          {f.known > 0 && <dd className="facts__sub muted num">{f.won} из {f.known}{f.known < f.rallies ? `, в ${f.rallies - f.known} не ясно` : ""}</dd>}
        </div>
        <div>
          <dt>Разобрали</dt>
          <dd className="num">{f.analyzedMin} мин</dd>
          {totalMin !== null && totalMin > f.analyzedMin && <dd className="facts__sub muted num">из {totalMin} мин видео</dd>}
        </div>
      </dl>
      {notes.length > 0 && (
        <div className="coverage" role="note">
          {notes.map((n) => <p key={n}>{n}</p>)}
        </div>
      )}
    </header>
  );
}

function TopInsights({ m, onOpen }: { m: MatchReport; onOpen: (i: Insight) => void }) {
  const top = m.insights.slice(0, 3);
  if (!top.length)
    return (
      <p className="muted report__noins">
        {m.stats ? "Явных закономерностей в этом матче не нашли." : "Главные выводы появятся, когда в разборе будут удары и места падения волана. Пока здесь только розыгрыши."}
      </p>
    );
  return (
    <section aria-labelledby="ins-title" className="report__insights">
      <h2 id="ins-title" className="sr-only">Главные выводы</h2>
      <ol className="insights" data-n={top.length}>
        {top.map((i) => (
          <li key={i.key} className="insight">
            <p className="insight__value figure">{i.value}</p>
            <p className="insight__text">{i.text}</p>
            {i.rally_ids.length > 0 && (
              <button type="button" className="link insight__link num" onClick={() => onOpen(i)}>
                Показать {fmt.count(i.rally_ids.length, "розыгрыш", "розыгрыша", "розыгрышей")}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Report() {
  const params = useSearchParams();
  const router = useRouter();
  const session = useSession();
  const { openUpload, version, toast, bump } = useShell();
  const id = params.get("id") ?? "";
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "rallies") as Tab;
  const filter = params.get("filter") ?? "all";
  const why = params.get("why") ?? "";
  const startRally = Number(params.get("r")) || null;
  const report = useAsync(() => source().getMatch(id), [id, version, session.user?.id], messageOf);
  const m = report.data;
  usePoll(report.reload, 3000, !!m && (isBusy(m.status) || m.status === "needs_setup"));
  const [autoNext, setAutoNext] = useState(false);
  const [request, setRequest] = useState<PlayRequest | null>(startRally ? { token: 1, rallyId: startRally } : null);
  const workRef = useRef<HTMLDivElement>(null);

  const setQuery = (next: { tab?: Tab; filter?: string; why?: string; r?: number | null }) => {
    const q = new URLSearchParams({ id, tab: next.tab ?? tab });
    const f = next.filter ?? filter;
    if (f !== "all") q.set("filter", f);
    const w = next.filter !== undefined ? next.why ?? "" : why;
    if (w && f.startsWith("ids:")) q.set("why", w);
    if (next.r) q.set("r", String(next.r));
    router.replace(`/app/match/?${q.toString()}`, { scroll: false });
  };

  const playList = (ids: number[], label: string) => {
    setQuery({ tab: "rallies", filter: `ids:${ids.join(",")}`, why: label });
    setAutoNext(true);
    setRequest((r) => ({ token: (r?.token ?? 0) + 1, rallyId: null }));
    window.setTimeout(() => workRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const openInsight = (i: Insight) => playList(i.rally_ids, `${i.value} ${i.text}`);

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const k = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(k + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length].id;
    setQuery({ tab: next });
    (document.getElementById(`tab-${next}`) as HTMLButtonElement | null)?.focus();
  };

  const list = useMemo(() => (m ? filterRallies(m.rallies, filter) : []), [m, filter]);
  const counts = useMemo(() => Object.fromEntries(RALLY_FILTERS.map((f) => [f.id, m ? filterRallies(m.rallies, f.id).length : 0])), [m]);

  if (!id || (report.error && !m))
    return (
      <div className="container page empty">
        <h1 className="page__title">{id ? "Не открылось" : "Матч не найден"}</h1>
        <p className="ink-2">{report.error || "В ссылке нет номера матча."}</p>
        <div className="row">
          {id && <button type="button" className="btn btn--quiet" onClick={report.reload}>Повторить</button>}
          <Link href="/app/" className="btn btn--primary">Все матчи</Link>
        </div>
      </div>
    );

  if (!m)
    return (
      <div className="container page report" aria-busy="true">
        <div className="skeleton" style={{ blockSize: 120 }} />
        <div className="skeleton" style={{ blockSize: 480 }} />
      </div>
    );

  if (m.status !== "ready") {
    const own = !m.example && session.mode === "api" && !!session.user;
    return (
      <div className="container page">
        <Link href="/app/" className="back"><ArrowLeft size={18} aria-hidden="true" /> Все матчи</Link>
        <div className="processing panel">
          <h1 className="report__title">{m.title}</h1>
          <p className="muted">{matchMeta(m)}</p>
          <MatchStatus m={m} canEdit={own} onSetup={() => openUpload({ setupId: m.id })} />
        </div>
      </div>
    );
  }

  const videoUrl = m.video?.url ? source().media(m.video.url) : null;
  const posterUrl = m.video?.poster ? source().media(m.video.poster) : null;
  const canDelete = !m.example && session.mode === "api" && !!session.user;

  const filterBar = filter.startsWith("ids:") ? (
    <div className="filter-note">
      <p>{why ? <>Розыгрыши из вывода: {why}</> : "Выбранные розыгрыши"}</p>
      <button type="button" className="btn btn--quiet btn--icon" onClick={() => { setAutoNext(false); setQuery({ filter: "all" }); }} aria-label="Показать все розыгрыши"><X size={16} weight="bold" /></button>
    </div>
  ) : (
    <div className="chips" role="group" aria-label="Фильтр розыгрышей">
      {RALLY_FILTERS.map((f) => (
        <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setQuery({ filter: f.id })}>
          {f.label} <span className="chip__n num">{counts[f.id]}</span>
        </button>
      ))}
    </div>
  );

  async function remove() {
    if (!window.confirm(`Удалить «${m!.title}»? Видео и разбор пропадут насовсем.`)) return;
    try {
      await source().deleteMatch(m!.id);
      bump();
      toast("Матч удален");
      router.push("/app/");
    } catch (e) {
      toast(messageOf(e));
    }
  }

  return (
    <div className="container page report">
      <Header m={m} />
      <TopInsights m={m} onOpen={openInsight} />
      <div className="report__tabs" ref={workRef}>
        <div className="seg" role="tablist" aria-label="Части разбора" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button key={t.id} id={`tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setQuery({ tab: t.id })}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="report__panel">
        {/* видео не размонтируем при смене вкладки: позиция и пауза сохраняются */}
        <div hidden={tab !== "rallies"}>
          <Workspace
            report={m}
            videoUrl={videoUrl}
            posterUrl={posterUrl}
            list={list}
            filterBar={filterBar}
            autoNext={autoNext}
            setAutoNext={setAutoNext}
            request={request}
            onSelect={() => {}}
          />
        </div>
        {tab === "stats" && <StatsPanel report={m} onOpen={playList} />}
        {tab === "advice" && <AdvicePanel insights={m.insights} onOpen={openInsight} />}
      </div>
      {canDelete && (
        <div className="report__foot">
          <button type="button" className="link link--danger" onClick={remove}>Удалить матч</button>
        </div>
      )}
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
