"use client";

// Состояние матча, пока отчета нет: ждет разметки, в очереди, разбирается, ошибка.
import type { MatchSummary } from "@/lib/types";

export const STATUS_LABEL: Record<MatchSummary["status"], string> = {
  uploading: "Загружается",
  needs_setup: "Ждет разметки",
  queued: "В очереди",
  processing: "Разбираем",
  ready: "Готов",
  failed: "Не получилось",
};

export const isBusy = (s: MatchSummary["status"]) => s === "queued" || s === "processing" || s === "uploading";

type Props = { m: MatchSummary; onSetup: () => void; canEdit: boolean };

export function MatchStatus({ m, onSetup, canEdit }: Props) {
  if (m.status === "needs_setup")
    return (
      <div className="mstatus">
        <p className="ink-2">Отметьте себя и углы корта на кадре, и мы начнем разбор</p>
        {canEdit && <button type="button" className="btn btn--primary btn--sm" onClick={onSetup}>Отметить себя</button>}
      </div>
    );
  if (m.status === "failed")
    return (
      <div className="mstatus">
        <p className="mstatus__error" role="alert">{m.error || "Разбор не получился"}</p>
        {canEdit && <button type="button" className="btn btn--quiet btn--sm" onClick={onSetup}>Попробовать снова</button>}
      </div>
    );
  if (m.status === "uploading")
    return (
      <div className="mstatus">
        <p className="ink-2">Видео еще загружается</p>
      </div>
    );
  const pct = m.status === "processing" && m.progress !== null ? Math.round(m.progress * 100) : 0;
  return (
    <div className="mstatus">
      <div className="mstatus__row">
        <span>{m.status === "queued" ? "В очереди на разбор" : m.stage || "Разбираем"}</span>
        {m.status === "processing" && <span className="num">{pct}%</span>}
      </div>
      <div className="mstatus__bar" role="progressbar" aria-label="Ход разбора" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} data-queued={m.status === "queued"}>
        <span style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <p className="muted mstatus__note">Страница обновится сама. Можно закрыть вкладку и вернуться позже</p>
    </div>
  );
}
