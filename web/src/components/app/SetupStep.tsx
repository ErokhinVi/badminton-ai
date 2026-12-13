"use client";

// Шаг «Кто есть кто» в две части на одном кадре: сначала тап на себя и партнера, потом четыре угла корта.
// Между углами рисуем разметку корта по гомографии, чтобы было видно, легли ли линии.
// Части разделены, чтобы на маленьком экране палец не цеплял угол вместо игрока.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { ArrowClockwise, ArrowLeft } from "@phosphor-icons/react";
import { applyH, COURT, courtLines, courtToFrame, isConvex, isSane, normalizeCorners, pinToBox, rotateCorners } from "@/lib/geometry";
import type { Format, Pt, SetupFrame, SetupIn, SetupPerson } from "@/lib/types";

const PAD = 0.25; // поле вокруг кадра: углы корта часто за его краем
const REACH = PAD - 0.03; // докуда можно утащить точку, чтобы она целиком оставалась на экране
const DEFAULT_CORNERS: [Pt, Pt, Pt, Pt] = [[0.12, 0.88], [0.88, 0.88], [0.7, 0.34], [0.3, 0.34]];

type Mark = { at: Pt; foot: Pt; person: number | null };
type Props = {
  frame: SetupFrame;
  imageUrl: string;
  defaultFormat: Format;
  busy: boolean;
  error: string;
  onSubmit: (s: SetupIn) => void;
};

const inside = (p: Pt, b: SetupPerson["box"]) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
const clampPad = (v: number) => Math.max(-REACH, Math.min(1 + REACH, v));
const inField = (c: Pt) => c[0] >= -REACH && c[0] <= 1 + REACH && c[1] >= -REACH && c[1] <= 1 + REACH;
// угол дальше поля вокруг кадра (так бывает у догадки сервера) рисуем у края поля
const pinToField = (c: Pt) => pinToBox(c, REACH);

export function SetupStep({ frame, imageUrl, defaultFormat, busy, error, onSubmit }: Props) {
  const W = frame.width || 1280;
  const H = frame.height || 720;
  const svgRef = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState<[number, number]>([0, 0]); // размер svg на экране
  const [format, setFormat] = useState<Format>(defaultFormat);
  const [me, setMe] = useState<Mark | null>(null);
  const [partner, setPartner] = useState<Mark | null>(null);
  const [corners, setCorners] = useState<[Pt, Pt, Pt, Pt]>(() => (frame.court_guess?.length === 4 ? (frame.court_guess as [Pt, Pt, Pt, Pt]) : DEFAULT_CORNERS));
  const [drag, setDrag] = useState<number | null>(null);
  const [imgError, setImgError] = useState(false);
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<"who" | "court">("who");
  // ошибку сервера прячем, как только пользователь поправил разметку
  const [showError, setShowError] = useState(false);
  useEffect(() => setShowError(!!error), [error]);
  useEffect(() => setShowError(false), [corners, me, partner, format]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const { width: w, height: h } = el.getBoundingClientRect();
      if (w && h) setBox([w, h]);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const quadOk = isConvex(corners);
  const Hm = useMemo(() => {
    const h = quadOk ? courtToFrame(corners) : null;
    return h && isSane(h) ? h : null;
  }, [corners, quadOk]);

  const toPx = (p: Pt) => [p[0] * W, p[1] * H] as const;
  const map = (c: Pt) => {
    const p = Hm && applyH(Hm, c);
    return p ? toPx(p) : null;
  };

  function svgPoint(clientX: number, clientY: number): Pt | null {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const q = pt.matrixTransform(m.inverse());
    return [q.x / W, q.y / H];
  }

  const fixCorners = (q: [Pt, Pt, Pt, Pt], m: Mark | null) => normalizeCorners(q, m ? m.foot : null);

  function assign(mark: Mark) {
    const same = (a: Mark | null) => a && ((mark.person !== null && a.person === mark.person) || (mark.person === null && a.person === null && Math.hypot(a.at[0] - mark.at[0], a.at[1] - mark.at[1]) < 0.03));
    setNote("");
    if (same(me)) {
      setMe(null);
      return;
    }
    if (same(partner)) {
      setPartner(null);
      return;
    }
    if (!me) {
      setMe(mark);
      setCorners((q) => fixCorners(q, mark));
      return;
    }
    if (format === "doubles" && !partner) {
      setPartner(mark);
      return;
    }
    setNote("Чтобы отметить другого игрока, сначала снимите отметку: нажмите на нее еще раз");
  }

  function tapFrame(e: React.MouseEvent<SVGSVGElement>) {
    if (drag !== null || phase !== "who") return;
    const p = svgPoint(e.clientX, e.clientY);
    if (!p || p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1) return;
    // самый маленький из найденных прямоугольников под пальцем
    let best: number | null = null;
    frame.people.forEach((pp, i) => {
      if (!inside(p, pp.box)) return;
      const area = (b: SetupPerson["box"]) => (b[2] - b[0]) * (b[3] - b[1]);
      if (best === null || area(pp.box) < area(frame.people[best].box)) best = i;
    });
    assign(best === null ? { at: p, foot: p, person: null } : { at: p, foot: frame.people[best].foot, person: best });
  }

  function personKey(i: number, e: KeyboardEvent) {
    if (phase !== "who" || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    const pp = frame.people[i];
    assign({ at: pp.foot, foot: pp.foot, person: i });
  }

  function cornerDown(i: number, e: RPointerEvent<SVGCircleElement>) {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag(i);
  }
  function cornerMove(i: number, e: RPointerEvent<SVGCircleElement>) {
    if (drag !== i) return;
    const p = svgPoint(e.clientX, e.clientY);
    if (!p) return;
    setCorners((q) => q.map((c, k) => (k === i ? [clampPad(p[0]), clampPad(p[1])] : c)) as [Pt, Pt, Pt, Pt]);
  }
  function cornerUp() {
    if (drag === null) return;
    // отпустили точку: приводим порядок углов к контракту (левый-правый и наша половина)
    window.setTimeout(() => setDrag(null), 0);
    setCorners((q) => (isConvex(q) ? fixCorners(q, me) : q));
  }
  function cornerKey(i: number, e: KeyboardEvent) {
    const step = e.shiftKey ? 0.02 : 0.004;
    const d: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    setCorners((q) => q.map((c, k) => (k === i ? [clampPad(pinToField(c)[0] + v[0]), clampPad(pinToField(c)[1] + v[1])] : c)) as [Pt, Pt, Pt, Pt]);
  }

  const needPartner = format === "doubles" && !partner;
  const ready = !!me && !!Hm;
  const hint =
    phase === "who"
      ? !me
        ? frame.people.length
          ? "Нажмите на себя. Найденных игроков мы обвели пунктиром"
          : "Нажмите на себя на кадре"
        : needPartner
          ? "Теперь на партнера. Если его не видно, жмите «Дальше»"
          : "Готово. Дальше отметим корт"
      : !Hm
        ? "Точки перепутались. Поставьте их на четыре угла корта по кругу"
        : corners.some((c) => !inField(c))
          ? "Один угол корта далеко за кадром, его точка стоит у края. Если линии легли криво, потяните ее"
          : frame.court_guess
          ? "Корт мы нашли сами. Проверьте, что линии легли на разметку, и поправьте точки, если нет"
          : "Перетащите точки на углы корта. Линии должны лечь на разметку, можно тянуть и за край кадра";

  function submit() {
    if (!me || !Hm) return;
    onSubmit({
      format,
      me: me.at,
      partner: format === "doubles" && partner ? partner.at : null,
      court: fixCorners(corners, me),
      names: null,
    });
  }

  // Игроков отмечаем на кадре во весь размер, углы корта тянем на кадре с полем вокруг
  const pad = phase === "court" ? PAD : 0;
  // svg может быть ограничен по высоте: тогда масштаб задает меньшая из сторон
  const px = box[0] && box[1] ? Math.max((W * (1 + 2 * pad)) / box[0], (H * (1 + 2 * pad)) / box[1]) : 1; // единиц кадра в пикселе экрана
  const r = 9 * px; // видимый радиус точки, 9 пикселей экрана
  const hit = 22 * px; // зона касания 44 пикселя
  const font = 13 * px;
  const vb = `${-pad * W} ${-pad * H} ${W * (1 + 2 * pad)} ${H * (1 + 2 * pad)}`;
  const roleOf = (i: number) => (me?.person === i ? "me" : partner?.person === i ? "partner" : "");
  const half = (x0: number, x1: number) => [[x0, 0], [x0, COURT.width], [x1, COURT.width], [x1, 0]].map((c) => map(c as Pt)).filter(Boolean) as (readonly [number, number])[];
  const ours = Hm ? half(0, COURT.net) : [];
  const labelAt = (c: Pt) => map(c);
  const usLabel = labelAt([COURT.net / 2, COURT.width / 2]);
  const themLabel = labelAt([COURT.net * 1.5, COURT.width / 2]);

  return (
    <div className="setup" data-phase={phase}>
      <p className="setup__step muted">{phase === "who" ? "Шаг 1 из 2: игроки" : "Шаг 2 из 2: корт"}</p>
      <div className="setup__stage">
        <svg
          ref={svgRef}
          className="setup__svg"
          viewBox={vb}
          role="group"
          aria-label={phase === "who" ? "Кадр из видео. Отметьте себя и партнера" : "Кадр из видео. Поставьте точки на углы корта"}
          onClick={tapFrame}
          data-dragging={drag !== null}
        >
          <rect x={-pad * W} y={-pad * H} width={W * (1 + 2 * pad)} height={H * (1 + 2 * pad)} className="setup__margin" />
          {!imgError ? (
            <image href={imageUrl} x={0} y={0} width={W} height={H} preserveAspectRatio="none" onError={() => setImgError(true)} />
          ) : (
            <text x={W / 2} y={H / 2} fontSize={font * 1.3} textAnchor="middle" className="setup__noimg">Кадр не загрузился</text>
          )}
          <rect x={0} y={0} width={W} height={H} className="setup__frame" />

          {phase === "court" && Hm && (
            <g className="setup__court" aria-hidden="true">
              {ours.length === 4 && <polygon points={ours.map((p) => p.join(",")).join(" ")} className="setup__ours" />}
              {courtLines().map(([a, b], i) => {
                const pa = map(a);
                const pb = map(b);
                if (!pa || !pb) return null;
                const net = a[0] === COURT.net && b[0] === COURT.net;
                return <line key={i} x1={pa[0]} y1={pa[1]} x2={pb[0]} y2={pb[1]} className={net ? "setup__net" : "setup__line"} />;
              })}
              {usLabel && <text x={usLabel[0]} y={usLabel[1]} fontSize={font} textAnchor="middle" className="setup__half">мы</text>}
              {themLabel && <text x={themLabel[0]} y={themLabel[1]} fontSize={font} textAnchor="middle" className="setup__half">они</text>}
            </g>
          )}
          {phase === "court" && !Hm && <polygon points={corners.map((c) => toPx(c).join(",")).join(" ")} className="setup__quad" aria-hidden="true" />}

          {frame.people.map((pp, i) => {
            const [u1, v1, u2, v2] = pp.box;
            const role = roleOf(i);
            const label = role === "me" ? "Это я" : role === "partner" ? "Партнер" : `Игрок ${i + 1}`;
            return (
              phase === "court" && !role ? null : (
              <g key={i} className="setup__person" data-role={role} {...(phase === "who" ? { role: "button", tabIndex: 0, "aria-pressed": !!role, "aria-label": `${label}. Нажмите, чтобы ${role ? "снять отметку" : "отметить"}` } : { "aria-hidden": true })} onKeyDown={(e) => personKey(i, e)}>
                <rect x={u1 * W} y={v1 * H} width={(u2 - u1) * W} height={(v2 - v1) * H} rx={4 * px} className="setup__box" />
                {role && (
                  <text x={((u1 + u2) / 2) * W} y={v1 * H - 6 * px} fontSize={font} textAnchor="middle" className="setup__tag">{label}</text>
                )}
              </g>
              )
            );
          })}
          {[me, partner].map((m, k) =>
            m && m.person === null ? (
              <g key={k} className="setup__raw" data-role={k === 0 ? "me" : "partner"} aria-hidden="true">
                <circle cx={m.at[0] * W} cy={m.at[1] * H} r={r * 1.2} />
                <text x={m.at[0] * W} y={m.at[1] * H - r * 2} fontSize={font} textAnchor="middle" className="setup__tag">{k === 0 ? "Это я" : "Партнер"}</text>
              </g>
            ) : null,
          )}

          {phase === "court" && corners.map((c, i) => {
            const [x, y] = toPx(pinToField(c));
            return (
              <g key={i} className="setup__corner" data-active={drag === i} data-out={!inField(c)}>
                <circle cx={x} cy={y} r={hit} className="setup__hit"
                  role="slider" tabIndex={0} aria-label={`Угол корта ${i + 1}. Стрелки двигают точку`}
                  aria-valuetext={inField(c) ? `${Math.round(c[0] * 100)}% по ширине, ${Math.round(c[1] * 100)}% по высоте` : "далеко за кадром"}
                  onPointerDown={(e) => cornerDown(i, e)} onPointerMove={(e) => cornerMove(i, e)} onPointerUp={cornerUp} onPointerCancel={cornerUp}
                  onClick={(e) => e.stopPropagation()} onKeyDown={(e) => cornerKey(i, e)} onKeyUp={(e) => { if (e.key.startsWith("Arrow")) setCorners((q) => (isConvex(q) ? fixCorners(q, me) : q)); }}
                />
                <circle cx={x} cy={y} r={r} className="setup__dot" />
              </g>
            );
          })}
        </svg>
      </div>

      <p className="setup__hint" aria-live="polite">{note || hint}</p>

      {phase === "who" ? (
        <>
          <div className="setup__bar">
            <div className="seg seg--sm" role="group" aria-label="Формат">
              <button type="button" aria-pressed={format === "doubles"} onClick={() => setFormat("doubles")}>Пара</button>
              <button type="button" aria-pressed={format === "singles"} onClick={() => { setFormat("singles"); setPartner(null); }}>Одиночка</button>
            </div>
          </div>
          <div className="upload__actions">
            <button type="button" className="btn btn--primary" disabled={!me} onClick={() => { setNote(""); setPhase("court"); }}>
              Дальше
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="setup__bar">
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => setCorners((q) => fixCorners(rotateCorners(q, 1), me))}>
              <ArrowClockwise size={18} aria-hidden="true" /> Повернуть разметку
            </button>
          </div>
          {error && showError && <p className="field__help field__help--error" role="alert">{error}</p>}
          <div className="upload__actions setup__actions">
            <button type="button" className="btn btn--quiet" onClick={() => setPhase("who")} disabled={busy}>
              <ArrowLeft size={18} aria-hidden="true" /> Игроки
            </button>
            <button type="button" className="btn btn--primary" disabled={!ready || busy} aria-busy={busy} onClick={submit}>
              {busy ? "Отправляем" : "Начать разбор"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
