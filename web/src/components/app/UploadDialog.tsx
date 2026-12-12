"use client";

import { useEffect, useId, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { CheckCircle, DeviceMobileCamera, FileVideo, X } from "@phosphor-icons/react";
import { Court } from "@/components/court/Court";
import { SvgLabel } from "@/components/court/SvgLabel";
import { COURT, fmt, type Format, type Pt } from "@/lib/data";
import { useStore } from "@/lib/store";

type Step = "file" | "guide" | "details" | "who";
type Props = { open: boolean; file?: File; onClose: () => void; onDone: (title: string) => void };

const UPLOAD_MS = 9000;
const isVideo = (f: File) => f.type.startsWith("video/") || /\.(mp4|mov|m4v)$/i.test(f.name);
const today = () => new Date().toISOString().slice(0, 10);

// люди на первом кадре: в прототипе кадр взят из тестовых данных
const PEOPLE: Pt[] = [[2.3, 1.8], [4.7, 4.2], [9.0, 2.2], [11.2, 4.3]];
const CORNERS: Pt[] = [[0, 0], [COURT.length, 0], [COURT.length, COURT.width], [0, COURT.width]];

export function UploadDialog({ open, file: dropped, onClose, onDone }: Props) {
  const store = useStore();
  const ref = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [step, setStep] = useState<Step>("file");
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [error, setError] = useState("");
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(today());
  const [format, setFormat] = useState<Format>(store.profile.format);
  const [roles, setRoles] = useState<(null | "me" | "partner")[]>([null, null, null, null]);
  const [corners, setCorners] = useState<Pt[]>(CORNERS);
  const [dragCorner, setDragCorner] = useState<number | null>(null);
  const [overZone, setOverZone] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setStep("file");
      setFile(null);
      setError("");
      setStartedAt(0);
      setTitle(`Матч ${fmt.date(new Date().toISOString())}`);
      setDate(today());
      setFormat(store.profile.format);
      setRoles([null, null, null, null]);
      setCorners(CORNERS);
      if (dropped) accept(dropped);
    }
    if (!open && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [startedAt]);
  const uploaded = startedAt ? Math.min(1, (now - startedAt) / UPLOAD_MS) : 0;

  function accept(f: File | { name: string; size: number; type?: string }) {
    if (f instanceof File && !isVideo(f)) {
      setError("Это не видео. Нужен файл MP4 или MOV.");
      return;
    }
    setError("");
    setFile({ name: f.name, size: f.size });
    setStartedAt(Date.now());
    setNow(Date.now());
    setStep(store.seenGuide ? "details" : "guide");
  }

  const gb = file ? fmt.num(file.size / 1024 ** 3) : "";
  const meIdx = roles.indexOf("me");
  const partnerIdx = roles.indexOf("partner");
  const ready = meIdx >= 0 && (format === "singles" || partnerIdx >= 0);

  function tapPerson(i: number) {
    setRoles((r) => {
      const next = [...r];
      if (next[i]) { next[i] = null; return next; }
      if (!next.includes("me")) next[i] = "me";
      else if (format === "doubles" && !next.includes("partner")) next[i] = "partner";
      return next;
    });
  }

  function cornerMove(e: RPointerEvent<SVGSVGElement>) {
    if (dragCorner === null) return;
    const svg = e.currentTarget;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    setCorners((c) => c.map((q, i) => (i === dragCorner ? [Math.max(-0.35, Math.min(COURT.length + 0.35, p.x)), Math.max(-0.35, Math.min(COURT.width + 0.35, p.y))] : q)) as Pt[]);
  }

  const stepNo = { file: 1, guide: 2, details: store.seenGuide ? 2 : 3, who: store.seenGuide ? 3 : 4 }[step];
  const total = store.seenGuide ? 3 : 4;
  const heading = { file: "Загрузить матч", guide: "Как снимать", details: "Детали матча", who: "Кто есть кто" }[step];

  return (
    <dialog ref={ref} className="dialog upload" aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      <div className="upload__head">
        <div>
          <p className="muted upload__count num">Шаг {stepNo} из {total}</p>
          <h2 id={titleId} className="upload__title">{heading}</h2>
        </div>
        <button type="button" className="btn btn--quiet btn--icon" onClick={onClose} aria-label="Закрыть окно загрузки"><X size={18} weight="bold" /></button>
      </div>

      {file && (
        <div className="upload__progress">
          <div className="upload__file"><FileVideo size={22} aria-hidden="true" /><span className="upload__name">{file.name}</span><span className="muted num">{uploaded < 1 ? `${Math.round(uploaded * 100)}%` : "Загружено"}</span></div>
          <div className="upload__bar" role="progressbar" aria-label="Загрузка видео" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(uploaded * 100)}><span style={{ transform: `scaleX(${uploaded})` }} /></div>
        </div>
      )}

      <div className="upload__body">
        {step === "file" && (
          <>
            <label
              className="drop"
              data-over={overZone}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOverZone(true); }}
              onDragLeave={() => setOverZone(false)}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOverZone(false); const f = e.dataTransfer.files[0]; if (f) accept(f); }}
            >
              <FileVideo size={40} aria-hidden="true" className="drop__icon" />
              <span className="drop__title">Перетащите видео сюда или выберите файл</span>
              <span className="muted">MP4 или MOV, до 4 ГБ, весь корт в кадре</span>
              <span className="btn btn--primary btn--sm drop__btn">Выбрать файл</span>
              <input ref={fileInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" className="drop__input" aria-describedby="upload-err" onChange={(e) => { const f = e.target.files?.[0]; if (f) accept(f); e.target.value = ""; }} />
            </label>
            <p id="upload-err" className={error ? "field__help field__help--error" : "field__help"} role={error ? "alert" : undefined}>{error}</p>
            <p className="upload__alt muted">
              Нет записи под рукой? <button type="button" className="link" onClick={() => accept({ name: "пример_матча.mov", size: 2.9 * 1024 ** 3 })}>Взять пример</button>
            </p>
          </>
        )}

        {step === "guide" && (
          <>
            <Court label="Телефон на штативе за задней линией по центру, весь корт в кадре">
              <polygon points={`-1,${COURT.width / 2} ${COURT.length + 0.2},-0.35 ${COURT.length + 0.2},${COURT.width + 0.35}`} className="how__fov" />
              <circle cx={-1} cy={COURT.width / 2} r={0.3} className="how__cam" />
            </Court>
            <ol className="rules">
              <li><DeviceMobileCamera size={22} aria-hidden="true" /> Телефон горизонтально, на штативе высотой 1,5-2 м</li>
              <li><span className="rules__n num" aria-hidden="true">2</span> За задней линией по центру, весь корт в кадре</li>
              <li><span className="rules__n num" aria-hidden="true">3</span> 1080p, 60 кадров в секунду, если телефон умеет</li>
            </ol>
            <div className="upload__actions">
              <button type="button" className="btn btn--primary" onClick={() => { store.markGuideSeen(); setStep("details"); }}>Понятно</button>
            </div>
          </>
        )}

        {step === "details" && (
          <form className="upload__form" onSubmit={(e) => { e.preventDefault(); setStep("who"); }}>
            <div className="field">
              <label htmlFor="up-title">Название</label>
              <input id="up-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="up-date">Дата</label>
              <input id="up-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <fieldset className="field">
              <legend>Формат</legend>
              <div className="seg" role="group" aria-label="Формат">
                <button type="button" aria-pressed={format === "doubles"} onClick={() => setFormat("doubles")}>Пара</button>
                <button type="button" aria-pressed={format === "singles"} onClick={() => setFormat("singles")}>Одиночка</button>
              </div>
              <p className="field__help">Мы определим сами, если ошиблись, поправьте</p>
            </fieldset>
            <div className="upload__actions">
              <button type="submit" className="btn btn--primary">Дальше</button>
            </div>
          </form>
        )}

        {step === "who" && (
          <>
            <p className="ink-2">{format === "doubles" ? "Нажмите на себя, потом на партнера. Золотые точки в углах корта можно перетащить." : "Нажмите на себя. Золотые точки в углах корта можно перетащить."}</p>
            <div className="frame">
              <Court label="Первый кадр видео: игроки и углы корта" className="frame__court" />
              <svg className="frame__over" viewBox={`-0.5 -0.5 ${COURT.length + 1} ${COURT.width + 1}`} onPointerMove={cornerMove} onPointerUp={() => setDragCorner(null)} onPointerLeave={() => setDragCorner(null)}>
                <polygon points={corners.map((c) => c.join(",")).join(" ")} className="frame__quad" />
                {corners.map((c, i) => (
                  <circle key={i} cx={c[0]} cy={c[1]} r={0.28} className="frame__corner" tabIndex={0} role="button" aria-label={`Угол корта ${i + 1}`} onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); setDragCorner(i); }} />
                ))}
                {PEOPLE.slice(0, format === "doubles" ? 4 : 2).map((p, i) => {
                  const role = roles[i];
                  const label = role === "me" ? "Это я" : role === "partner" ? "Мой партнер" : i >= 2 ? `Соперник ${i - 1}` : "Игрок";
                  return (
                    <g key={i} transform={`translate(${p[0]} ${p[1]})`} className="frame__person" data-role={role ?? ""} role="button" tabIndex={0} aria-pressed={!!role} aria-label={`Игрок ${i + 1}: ${label}`} onClick={() => tapPerson(i)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tapPerson(i); } }}>
                      <circle r={0.62} className="frame__hit" />
                      <circle r={0.45} className="frame__ring" />
                      {role && <SvgLabel x={0} y={-0.95} className="frame__tag" size={0.03}>{label}</SvgLabel>}
                    </g>
                  );
                })}
              </svg>
            </div>
            <p className="muted upload__hint" aria-live="polite">
              {meIdx < 0 ? "Где вы на кадре?" : format === "doubles" && partnerIdx < 0 ? "Теперь партнер" : <><CheckCircle size={18} weight="fill" className="upload__ok" aria-hidden="true" /> Готово. Соперники будут «Соперник 1» и «Соперник 2».</>}
            </p>
            <div className="upload__actions">
              <button type="button" className="btn btn--quiet" onClick={() => setStep("details")}>Назад</button>
              <button type="button" className="btn btn--primary" disabled={!ready} onClick={() => { store.addUpload({ id: `u-${Date.now()}`, title: title || "Матч", date: `${date}T12:00:00`, format }); onDone(title || "Матч"); }}>Готово, анализируйте</button>
            </div>
          </>
        )}
      </div>
      {file && step !== "file" && uploaded < 1 && <p className="upload__foot muted">Окно можно закрыть, загрузка продолжится{gb ? `. Файл ${gb} ГБ` : ""}.</p>}
    </dialog>
  );
}
