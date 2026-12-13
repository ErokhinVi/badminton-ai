"use client";

// Рабочая зона отчета: видео с полетом волана, список розыгрышей и схема корта.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowsOut, CaretLeft, CaretRight, Pause, Play, SkipBack, SkipForward } from "@phosphor-icons/react";
import { CourtPlan, planNotes } from "@/components/court/CourtPlan";
import { fmt } from "@/lib/format";
import { endLabel, scoreText, winnerLabel } from "@/lib/report";
import { contentRect, rallyAt, TAIL_S, visibleSegments } from "@/lib/track";
import type { MatchReport, Rally } from "@/lib/types";

export type PlayRequest = { token: number; rallyId: number | null };

type Props = {
  report: MatchReport;
  videoUrl: string | null;
  posterUrl: string | null;
  list: Rally[];
  filterBar: ReactNode;
  autoNext: boolean;
  setAutoNext: (v: boolean) => void;
  /** Внешняя команда «играть розыгрыш» (из вывода, зоны или ссылки): token меняется на каждую команду. */
  request: PlayRequest | null;
  onSelect: (id: number) => void;
};

const AFTER_S = 1; // сколько смотрим после конца розыгрыша перед переходом к следующему
const BEFORE_S = 1; // с какого момента до подачи начинаем

/** Полет волана поверх видео: только точки трека текущего розыгрыша, не позже текущего времени. */
function drawTrack(canvas: HTMLCanvasElement, video: HTMLVideoElement, rallies: Rally[]) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const t = video.currentTime;
  const r = rallyAt(rallies, t);
  if (!r || !r.track.length) return;
  const segs = visibleSegments(r.track, t);
  if (!segs.length) return;
  const rect = contentRect(canvas.width, canvas.height, video.videoWidth, video.videoHeight);
  const dpr = canvas.width / Math.max(1, canvas.clientWidth);
  const color = getComputedStyle(canvas).color;
  const X = (u: number) => rect.x + u * rect.w;
  const Y = (v: number) => rect.y + v * rect.h;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = 3 * dpr;
  for (const seg of segs) {
    // каждый отрезок отдельно: между отрезками ничего не рисуем
    for (let i = 1; i < seg.length; i++) {
      ctx.globalAlpha = Math.max(0.05, 1 - seg[i].age / TAIL_S);
      ctx.beginPath();
      ctx.moveTo(X(seg[i - 1].u), Y(seg[i - 1].v));
      ctx.lineTo(X(seg[i].u), Y(seg[i].v));
      ctx.stroke();
    }
    const head = seg[seg.length - 1];
    if (head.age < 0.1 || seg.length === 1) {
      ctx.globalAlpha = Math.max(0.2, 1 - head.age / TAIL_S);
      ctx.beginPath();
      ctx.arc(X(head.u), Y(head.v), 4.5 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

export function Workspace({ report, videoUrl, posterUrl, list, filterBar, autoNext, setAutoNext, request, onSelect }: Props) {
  const rallies = report.rallies;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [duration, setDuration] = useState(report.video?.duration ?? 0);
  const [videoError, setVideoError] = useState(false);
  const [selId, setSelId] = useState<number | null>(list[0]?.id ?? null);
  const [missing, setMissing] = useState<number | null>(null); // розыгрыш, которого нет в видео
  const pendingSeek = useRef<number | null>(null);
  // после клика по розыгрышу видео встает за секунду до подачи, где на экране может быть хвост
  // предыдущего: пока не дошли до выбранного, подсветку списка не трогаем
  const lock = useRef<number | null>(null);
  const autoRef = useRef({ autoNext, list, selId });
  autoRef.current = { autoNext, list, selId };

  const fps = report.video?.fps || 30;
  const hasVideo = !!videoUrl && !videoError;
  const sel = rallies.find((r) => r.id === selId) ?? null;
  const onScreen = rallyAt(rallies, t);
  const shown = hasVideo ? (onScreen ?? sel) : sel;
  // без видео время стоит в конце выбранного розыгрыша: на схеме все, что о нем известно
  const planT = hasVideo ? t : sel ? sel.t1 : 0;

  const redraw = useCallback(() => {
    const v = videoRef.current;
    const c = canvasRef.current;
    if (v && c) drawTrack(c, v, rallies);
  }, [rallies]);

  const seek = useCallback((time: number) => {
    const v = videoRef.current;
    if (!v) return;
    if (v.readyState < 1) pendingSeek.current = time;
    else v.currentTime = time;
  }, []);

  const playRally = useCallback(
    (r: Rally, play = true) => {
      setSelId(r.id);
      lock.current = r.id;
      onSelect(r.id);
      const v = videoRef.current;
      if (!v || !hasVideo) return;
      const dur = v.duration || duration;
      if (dur && r.t0 > dur) {
        lock.current = null;
        setMissing(r.id);
        v.pause();
        return;
      }
      setMissing(null);
      seek(Math.max(0, r.t0 - BEFORE_S));
      if (play) void v.play().catch(() => setPlaying(false));
    },
    [hasVideo, duration, seek, onSelect],
  );

  // команда снаружи: проиграть розыгрыш (или первый из списка)
  useEffect(() => {
    if (!request) return;
    const r = request.rallyId !== null ? rallies.find((x) => x.id === request.rallyId) : autoRef.current.list[0];
    if (r) playRally(r, request.rallyId === null || autoRef.current.autoNext);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.token]);

  // время видео: кадр за кадром рисуем трек, в React отдаем раз в 100 мс
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !hasVideo) return;
    let raf = 0;
    let lastUi = 0;
    const tick = () => {
      redraw();
      const now = performance.now();
      if (now - lastUi > 100) {
        lastUi = now;
        setT(v.currentTime);
        const { autoNext: auto, list: l, selId: id } = autoRef.current;
        const cur = l.find((x) => x.id === id);
        if (auto && cur && v.currentTime > cur.t1 + AFTER_S) {
          const k = l.indexOf(cur);
          const nextR = l[k + 1];
          if (nextR) playRally(nextR);
          else v.pause();
        }
      }
      if (!v.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onPause = () => {
      setPlaying(false);
      setT(v.currentTime);
      redraw();
    };
    const onSeeked = () => {
      setT(v.currentTime);
      redraw();
    };
    const onMeta = () => {
      if (v.duration && Number.isFinite(v.duration)) setDuration(v.duration);
      if (pendingSeek.current !== null) {
        v.currentTime = pendingSeek.current;
        pendingSeek.current = null;
      }
      redraw();
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("seeked", onSeeked);
    v.addEventListener("timeupdate", onSeeked);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("ratechange", () => setRate(v.playbackRate));
    if (v.readyState >= 1) onMeta();
    return () => {
      cancelAnimationFrame(raf);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("seeked", onSeeked);
      v.removeEventListener("timeupdate", onSeeked);
      v.removeEventListener("loadedmetadata", onMeta);
    };
  }, [hasVideo, redraw, playRally]);

  // холст под размер видео в пикселях экрана
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(c.clientWidth * dpr);
      c.height = Math.round(c.clientHeight * dpr);
      redraw();
    });
    ro.observe(c);
    return () => ro.disconnect();
  }, [redraw, hasVideo]);

  // список следует за видео: подсвечиваем розыгрыш, который сейчас на экране
  useEffect(() => {
    if (lock.current !== null) {
      if (onScreen?.id !== lock.current) return;
      lock.current = null;
    }
    if (onScreen && onScreen.id !== selId) setSelId(onScreen.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onScreen?.id]);

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-rally="${selId}"]`);
    if (!row || !listRef.current) return;
    const box = listRef.current.getBoundingClientRect();
    const rb = row.getBoundingClientRect();
    // крутим только сам список, не страницу
    if (rb.top < box.top || rb.bottom > box.bottom) listRef.current.scrollTop += rb.top - box.top - box.height / 3;
  }, [selId]);

  const toggle = () => {
    const v = videoRef.current;
    if (!v || !hasVideo) return;
    if (v.paused) {
      if (sel && v.currentTime < sel.t0 - BEFORE_S - 0.5 && missing === null) seek(Math.max(0, sel.t0 - BEFORE_S));
      void v.play().catch(() => setPlaying(false));
    } else v.pause();
  };
  const frame = (dir: number) => {
    const v = videoRef.current;
    if (!v || !hasVideo) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + dir / fps));
  };
  const jump = (dir: number) => {
    if (!list.length) return;
    const k = list.findIndex((r) => r.id === selId);
    const r = k < 0 ? list[0] : list[Math.max(0, Math.min(list.length - 1, k + dir))];
    playRally(r);
  };
  const setSpeed = (s: number) => {
    const v = videoRef.current;
    if (v) v.playbackRate = s;
    setRate(s);
  };

  function playerKeys(e: KeyboardEvent) {
    if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
    if (e.target instanceof HTMLInputElement) return;
    const k = e.key;
    if (k === " " || k === "k" || k === "л") {
      e.preventDefault();
      toggle();
    } else if (k === "ArrowLeft" || k === "," || k === "б") {
      e.preventDefault();
      if (e.shiftKey) seek(Math.max(0, (videoRef.current?.currentTime ?? 0) - 5));
      else frame(-1);
    } else if (k === "ArrowRight" || k === "." || k === "ю") {
      e.preventDefault();
      if (e.shiftKey) seek((videoRef.current?.currentTime ?? 0) + 5);
      else frame(1);
    }
  }

  function listKeys(e: KeyboardEvent) {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-rally]") ?? []);
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(rows.length - 1, i + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, i - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = rows.length - 1;
    if (next < 0) return;
    e.preventDefault();
    rows[next]?.focus();
  }

  const fullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => {});
  };

  const games = useMemo(() => {
    const g = new Map<number, Rally[]>();
    for (const r of list) g.set(r.game, [...(g.get(r.game) ?? []), r]);
    return [...g.entries()];
  }, [list]);
  const focusIdx = Math.max(0, list.findIndex((r) => r.id === selId));
  const notes = planNotes(shown, planT);
  const total = duration || report.video?.duration || 0;

  return (
    <div className="ws">
      <div className="ws__main">
        <div className="player" onKeyDown={playerKeys}>
          <div className="player__stage" ref={stageRef} role="region" tabIndex={hasVideo ? 0 : -1} aria-label="Видео матча. Пробел: пауза, стрелки: кадр назад и вперед" onClick={(e) => { if (e.target === e.currentTarget || e.target === canvasRef.current) toggle(); }}>
            {videoUrl && !videoError ? (
              <>
                <video
                  ref={videoRef}
                  className="player__video"
                  src={videoUrl}
                  poster={posterUrl ?? undefined}
                  preload="metadata"
                  playsInline
                  onError={() => setVideoError(true)}
                  style={{ aspectRatio: report.video ? `${report.video.width} / ${report.video.height}` : "16 / 9" }}
                />
                <canvas ref={canvasRef} className="player__canvas" aria-hidden="true" />
                <span className="player__otime num" aria-hidden="true">{fmt.clock(t)} / {fmt.clock(total)}</span>
                {missing !== null && <p className="player__note">Розыгрыша {missing} нет в этом видео</p>}
              </>
            ) : (
              <div className="player__empty">
                <p>{videoUrl ? "Видео не загрузилось" : "Видео к этому разбору нет"}</p>
                {videoUrl && <button type="button" className="btn btn--quiet btn--sm" onClick={() => setVideoError(false)}>Попробовать снова</button>}
              </div>
            )}
          </div>

          <div className="player__bar">
            <div className="player__group">
              <button type="button" className="btn btn--quiet btn--icon" onClick={() => jump(-1)} aria-label="Предыдущий розыгрыш" disabled={!list.length}><SkipBack size={18} weight="fill" /></button>
              <button type="button" className="btn btn--primary btn--icon player__play" onClick={toggle} aria-label={playing ? "Пауза" : "Смотреть"} disabled={!hasVideo}>
                {playing ? <Pause size={20} weight="fill" /> : <Play size={20} weight="fill" />}
              </button>
              <button type="button" className="btn btn--quiet btn--icon" onClick={() => jump(1)} aria-label="Следующий розыгрыш" disabled={!list.length}><SkipForward size={18} weight="fill" /></button>
            </div>
            <span className="player__time num" aria-live="off">{fmt.clock(t)}<span className="muted"> / {fmt.clock(total)}</span></span>
            <div className="player__group player__group--end">
              <button type="button" className="btn btn--quiet btn--icon player__frame" onClick={() => frame(-1)} aria-label="Кадр назад" disabled={!hasVideo}><CaretLeft size={18} /></button>
              <button type="button" className="btn btn--quiet btn--icon player__frame" onClick={() => frame(1)} aria-label="Кадр вперед" disabled={!hasVideo}><CaretRight size={18} /></button>
              <div className="seg seg--sm" role="group" aria-label="Скорость">
                <button type="button" aria-pressed={rate === 0.5} onClick={() => setSpeed(0.5)} className="num">0,5×</button>
                <button type="button" aria-pressed={rate === 1} onClick={() => setSpeed(1)} className="num">1×</button>
              </div>
              <button type="button" className="btn btn--quiet btn--icon" onClick={fullscreen} aria-label="Во весь экран" disabled={!hasVideo}><ArrowsOut size={18} /></button>
            </div>
          </div>

          {hasVideo && total > 0 && (
            <div className="scrub">
              <div className="scrub__marks" aria-hidden="true">
                {list.map((r) => (
                  <span key={r.id} className="scrub__mark" data-w={r.winner ?? "none"} data-sel={r.id === selId} style={{ insetInlineStart: `${Math.min(100, (r.t0 / total) * 100)}%`, inlineSize: `${Math.max(0.25, ((r.t1 - r.t0) / total) * 100)}%` }} />
                ))}
              </div>
              <input type="range" className="scrub__input" min={0} max={total} step={0.1} value={Math.min(t, total)} aria-label="Перемотка" aria-valuetext={fmt.clock(t)}
                onChange={(e) => { lock.current = null; seek(+e.target.value); }} />
            </div>
          )}
          <label className="switch player__auto">
            <input type="checkbox" checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)} />
            <span className="switch__track" aria-hidden="true" />
            Дальше по списку сам
          </label>
          <p className="muted player__keys">Пробел: пауза. Стрелки: кадр назад и вперед, с Shift на 5 секунд</p>
        </div>

        <section className="rinfo" aria-label="Текущий розыгрыш">
          <div className="rinfo__text">
            {shown ? (
              <>
                <h3 className="rinfo__title">Розыгрыш {shown.id}<span className="muted num"> из {report.demo_window?.rallies_total ?? rallies.length}</span></h3>
                <dl className="rinfo__facts">
                  <div><dt>Гейм</dt><dd className="num">{shown.game}</dd></div>
                  <div><dt>Счет до</dt><dd className="num">{scoreText(shown) ?? "не видно"}</dd></div>
                  <div><dt>Подача</dt><dd>{shown.server === "us" ? "наша" : shown.server === "them" ? "их" : "не видно"}</dd></div>
                  <div><dt>Итог</dt><dd data-w={shown.winner ?? "none"}>{winnerLabel(shown)}</dd></div>
                  <div><dt>Как</dt><dd>{endLabel(shown)}</dd></div>
                  <div><dt>Длина</dt><dd className="num">{fmt.duration(shown.t1 - shown.t0)}</dd></div>
                </dl>
                <ul className="rinfo__notes">
                  {notes.map((n) => <li key={n} className="muted">{n}</li>)}
                  {!shown.track.length && <li className="muted">Полет волана: не видно</li>}
                </ul>
              </>
            ) : (
              <p className="muted">Между розыгрышами</p>
            )}
          </div>
          <figure className="rinfo__plan">
            <CourtPlan rally={shown} t={planT} label={shown ? `Схема корта, розыгрыш ${shown.id}. Наша половина снизу` : "Схема корта"} />
            <figcaption className="muted">Мы снизу</figcaption>
          </figure>
        </section>
      </div>

      <aside className="ws__side" aria-label="Розыгрыши">
        {filterBar}
        <p className="muted num ws__count">{fmt.count(list.length, "розыгрыш", "розыгрыша", "розыгрышей")}</p>
        {list.length ? (
          <div className="rlist" ref={listRef} onKeyDown={listKeys}>
            {games.map(([game, rs]) => (
              <section key={game} className="rlist__game" aria-label={`Гейм ${game}`}>
                <h3 className="rlist__head">Гейм {game}</h3>
                <ol className="rlist__items">
                  {rs.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="rrow"
                        data-rally={r.id}
                        aria-current={r.id === selId ? "true" : undefined}
                        tabIndex={list[focusIdx]?.id === r.id ? 0 : -1}
                        onClick={() => playRally(r)}
                        aria-label={`Розыгрыш ${r.id}. ${scoreText(r) ? `Счет ${scoreText(r)}. ` : ""}${winnerLabel(r)}, ${endLabel(r).toLowerCase()}, ${fmt.duration(r.t1 - r.t0)}`}
                      >
                        <span className="rrow__id num">{r.id}</span>
                        <span className="rrow__score num">{scoreText(r) ?? ""}</span>
                        <span className="rrow__what">
                          <span className="rrow__win" data-w={r.winner ?? "none"}>{winnerLabel(r)}</span>
                          <span className="rrow__end muted">{endLabel(r)}</span>
                        </span>
                        <span className="rrow__dur num muted">{fmt.duration(r.t1 - r.t0)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : (
          <p className="muted ws__none">{rallies.length ? "Таких розыгрышей в матче нет" : "Розыгрыши в этом видео не нашли"}</p>
        )}
      </aside>
    </div>
  );
}
