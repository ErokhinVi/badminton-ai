"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { FileVideo, X } from "@phosphor-icons/react";
import { source } from "@/lib/backend";
import { fmt } from "@/lib/format";
import { ApiError, messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";
import type { Format, SetupFrame, SetupIn } from "@/lib/types";
import { ShootingGuide } from "./ShootingGuide";
import { SetupStep } from "./SetupStep";
import { useUploads } from "./uploads";

type Step = "demo" | "login" | "file" | "details" | "upload" | "prepare" | "who";
type Props = {
  open: boolean;
  file?: File;
  setupId?: string;
  onClose: () => void;
  onStarted: (title: string) => void;
  onChanged: () => void;
};

const isVideo = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v)$/i.test(f.name);
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const PREPARE_TRIES = 60; // кадр для настройки ждем до двух минут

export function UploadDialog({ open, file: dropped, setupId, onClose, onStarted, onChanged }: Props) {
  const session = useSession();
  const uploads = useUploads();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [step, setStep] = useState<Step>("file");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(isoDay(new Date()));
  const [matchId, setMatchId] = useState("");
  const [matchTitle, setMatchTitle] = useState("");
  const [setup, setSetup] = useState<SetupFrame | null>(null);
  const [prepareError, setPrepareError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [showGuide, setShowGuide] = useState(false);

  function accept(f: File) {
    if (!isVideo(f)) {
      setFileError("Это не видео. Нужен файл MP4 или MOV");
      setStep("file");
      return;
    }
    setFileError("");
    setFile(f);
    const day = f.lastModified ? new Date(f.lastModified) : new Date();
    setDate(isoDay(day));
    setTitle(`Матч ${fmt.date(isoDay(day))}`);
    setStep("details");
  }

  // открытие окна: выбираем, с какого шага начать
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setFileError("");
      setSubmitError("");
      setPrepareError("");
      setSetup(null);
      setBusy(false);
      setShowGuide(!session.seenGuide);
      const up = uploads.state;
      if (session.mode === "static") setStep("demo");
      else if (session.status === "ready" && !session.user) setStep("login");
      else if (setupId) {
        setMatchId(setupId);
        setMatchTitle("");
        setStep("prepare");
      } else if (up.phase === "uploading" || up.phase === "finishing" || up.phase === "error") setStep("upload");
      else if (dropped) accept(dropped);
      else {
        setFile(null);
        setStep("file");
      }
    }
    if (!open && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // загрузка закончилась при открытом окне: сразу к кадру
  useEffect(() => {
    if (!open) return;
    const s = uploads.state;
    if (s.phase === "done") {
      setMatchId(s.match.id);
      setMatchTitle(s.match.title || s.title);
      uploads.reset();
      onChanged();
      setStep("prepare");
    }
    if (s.phase === "cancelled") {
      uploads.reset();
      setFileError("Загрузку отменили");
      setStep("file");
    }
  }, [open, uploads, onChanged]);

  // ждем кадр для настройки: сервер готовит его после загрузки (статус uploading).
  // Спрашиваем статус в списке, а за кадром идем, только когда он готов: так в консоли нет лишних 409.
  useEffect(() => {
    if (!open || step !== "prepare" || !matchId) return;
    let alive = true;
    let tries = 0;
    let timer = 0;
    const later = () => {
      if (tries < PREPARE_TRIES) timer = window.setTimeout(tick, 2000);
      else setPrepareError("Кадр еще не готов. Закройте окно: матч будет в списке с кнопкой «Отметить себя»");
    };
    const tick = async () => {
      tries++;
      try {
        const m = (await source().listMatches()).find((x) => x.id === matchId);
        if (!alive) return;
        if (!m) throw new ApiError(404, "Матч не найден");
        if (m.status === "uploading") return later();
        if (m.status === "failed" && !setupId) throw new ApiError(422, m.error ?? "Не получилось подготовить видео");
        const f = await source().getSetup(matchId);
        if (!alive) return;
        setSetup(f);
        setStep("who");
      } catch (e) {
        if (!alive) return;
        const waiting = e instanceof ApiError && (e.status === 425 || e.status === 503);
        if (waiting) later();
        else setPrepareError(messageOf(e));
      }
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, step, matchId, setupId]);

  function startUpload() {
    if (!file) return;
    session.markGuideSeen();
    uploads.start(file, { title: title.trim() || `Матч ${fmt.date(date)}`, date });
    setStep("upload");
  }

  async function submitSetup(s: SetupIn) {
    setBusy(true);
    setSubmitError("");
    try {
      const m = await source().postSetup(matchId, s);
      onStarted(m?.title || matchTitle || "Матч");
    } catch (e) {
      setSubmitError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const up = uploads.state;
  const pct = up.phase === "uploading" ? Math.floor((up.sent / Math.max(1, up.total)) * 100) : up.phase === "finishing" ? 100 : 0;
  const heading: Record<Step, string> = {
    demo: "Загрузить матч",
    login: "Загрузить матч",
    file: "Загрузить матч",
    details: "Загрузить матч",
    upload: "Загружаем видео",
    prepare: "Кто есть кто",
    who: "Кто есть кто",
  };
  const defaultFormat: Format = setup && setup.people.length > 0 && setup.people.length < 3 ? "singles" : "doubles";

  return (
    <dialog ref={ref} className="dialog upload" data-step={step} aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      <div className="upload__head">
        <h2 id={titleId} className="upload__title">{heading[step]}</h2>
        <button type="button" className="btn btn--quiet btn--icon" onClick={onClose} aria-label="Закрыть окно">
          <X size={18} weight="bold" />
        </button>
      </div>

      <div className="upload__body">
        {step === "demo" && (
          <div className="upload__stub">
            <p className="upload__lead">В демо загрузка недоступна</p>
            <p className="ink-2">Здесь только примеры, два матча нашей команды. Свой матч можно загрузить в полной версии, где работает сервер.</p>
            <div className="upload__actions upload__actions--start">
              <button type="button" className="btn btn--primary" onClick={onClose}>Смотреть примеры</button>
            </div>
          </div>
        )}

        {step === "login" && (
          <div className="upload__stub">
            <p className="upload__lead">Сначала войдите</p>
            <p className="ink-2">Матчи привязаны к почте: так разбор увидите только вы.</p>
            <div className="upload__actions upload__actions--start">
              <Link href="/login/?next=%2Fapp%2F" className="btn btn--primary" onClick={onClose}>Войти</Link>
            </div>
          </div>
        )}

        {step === "file" && (
          <>
            {showGuide && <ShootingGuide />}
            <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files[0]; if (f) accept(f); }}>
              <FileVideo size={36} aria-hidden="true" className="drop__icon" />
              <span className="drop__title">Перетащите видео сюда или выберите файл</span>
              <span className="muted">MP4 или MOV с телефона, весь корт в кадре</span>
              <span className="btn btn--primary btn--sm drop__btn">Выбрать файл</span>
              <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" className="drop__input" aria-describedby="upload-err"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) accept(f); e.target.value = ""; }} />
            </label>
            <p id="upload-err" className={fileError ? "field__help field__help--error" : "field__help"} role={fileError ? "alert" : undefined}>{fileError}</p>
            {!showGuide && <button type="button" className="link upload__guide-link" onClick={() => setShowGuide(true)}>Как снимать</button>}
          </>
        )}

        {step === "details" && file && (
          <form className="upload__form" onSubmit={(e) => { e.preventDefault(); startUpload(); }}>
            <div className="upload__file">
              <FileVideo size={22} aria-hidden="true" />
              <span className="upload__name">{file.name}</span>
              <span className="muted num">{fmt.num(file.size / 1024 ** 3, 2)} ГБ</span>
            </div>
            <div className="field">
              <label htmlFor="up-title">Название</label>
              <input id="up-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="up-date">Дата игры</label>
              <input id="up-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <div className="upload__actions">
              <button type="button" className="btn btn--quiet" onClick={() => { setFile(null); setStep("file"); }}>Другой файл</button>
              <button type="submit" className="btn btn--primary">Загрузить</button>
            </div>
          </form>
        )}

        {step === "upload" && (
          <div className="upload__progress">
            <div className="upload__file">
              <FileVideo size={22} aria-hidden="true" />
              <span className="upload__name">{up.phase === "uploading" || up.phase === "finishing" || up.phase === "error" ? up.name : file?.name}</span>
              <span className="num">{up.phase === "error" ? "" : `${pct}%`}</span>
            </div>
            <div className="upload__bar" role="progressbar" aria-label="Загрузка видео" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <span style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
            {up.phase === "uploading" && <p className="muted">Окно можно закрыть, загрузка продолжится. Не закрывайте вкладку</p>}
            {up.phase === "finishing" && <p className="muted" aria-live="polite">Файл у нас. Готовим видео и кадр для разметки</p>}
            {up.phase === "error" && <p className="field__help field__help--error" role="alert">{up.message}</p>}
            <div className="upload__actions">
              {(up.phase === "uploading" || up.phase === "finishing") && (
                <button type="button" className="btn btn--quiet" onClick={() => uploads.cancel()}>Отменить загрузку</button>
              )}
              {up.phase === "error" && (
                <>
                  <button type="button" className="btn btn--quiet" onClick={() => { uploads.reset(); setStep("file"); }}>Другой файл</button>
                  {file && <button type="button" className="btn btn--primary" onClick={startUpload}>Попробовать снова</button>}
                </>
              )}
            </div>
          </div>
        )}

        {step === "prepare" && (
          <div className="upload__stub" aria-live="polite">
            {prepareError ? (
              <>
                <p className="field__help field__help--error" role="alert">{prepareError}</p>
                <div className="upload__actions upload__actions--start">
                  <button type="button" className="btn btn--quiet" onClick={onClose}>Закрыть</button>
                </div>
              </>
            ) : (
              <>
                <div className="skeleton upload__frame-skeleton" />
                <p className="muted">Готовим кадр из видео</p>
              </>
            )}
          </div>
        )}

        {step === "who" && setup && (
          <SetupStep frame={setup} imageUrl={source().media(setup.frame_url)} defaultFormat={defaultFormat} busy={busy} error={submitError} onSubmit={submitSetup} />
        )}
      </div>
    </dialog>
  );
}
