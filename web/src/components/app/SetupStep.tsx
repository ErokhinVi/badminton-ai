"use client";

// Шаг «Кто есть кто» в две части на одном кадре: сначала тап на себя и партнера, потом точки корта.
// Корт задаем известными точками (углы, стойки сетки, концы линий подачи), а не обязательно четырьмя углами:
// у камеры сбоку у сетки один угол далеко за кадром, а другой вообще за камерой.
// Рядом с кадром схема корта: на ней горит точка, которую ставить сейчас; любую другую точку схемы можно выбрать,
// если эту не видно. Как только точек 4, поверх кадра рисуем разметку по гомографии, чтобы было видно, легли ли линии.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { ArrowCounterClockwise, ArrowLeft, EyeSlash, Trash } from "@phosphor-icons/react";
import { applyH, clipPolygon, clipSegment, COURT, courtLines, courtPointsProblem, frontSign, homographyN, invert, type PointsProblem } from "@/lib/geometry";
import { flipForMe, fromGuess, KEY_POINTS, keyLabel, keyTip, nextKey, ORDER, schemeXY, SUGGESTED, type CameraMode, type KeyId } from "@/lib/courtPoints";
import type { Format, Pt, SetupFrame, SetupIn, SetupPerson } from "@/lib/types";

const PAD = 0.12; // поле вокруг кадра: точку можно чуть вынести за край, а линии видно и за кадром
const REACH = PAD - 0.02; // докуда можно утащить точку, чтобы она целиком оставалась на экране
const BOX: [number, number, number, number] = [-1, -1, 2, 2]; // докуда рисуем разметку, доли кадра

type Mark = { at: Pt; foot: Pt; person: number | null };
type Placed = Partial<Record<KeyId, Pt>>;
type Props = {
  frame: SetupFrame;
  imageUrl: string;
  defaultFormat: Format;
  busy: boolean;
  error: string;
  onSubmit: (s: SetupIn) => void;
};

const MODES: { id: CameraMode; label: string }[] = [
  { id: "side", label: "Сбоку у сетки" },
  { id: "behind", label: "За задней линией" },
];

/** Значок к выбору камеры: корт сверху и где телефон. */
function CamIcon({ mode }: { mode: CameraMode }) {
  const side = mode === "side";
  return (
    <svg className="setup__cam-icon" viewBox="0 0 40 28" aria-hidden="true">
      <rect x={side ? 6 : 13} y={side ? 4 : 1} width={side ? 28 : 14} height={side ? 14 : 22} rx={1} />
      <line x1={side ? 20 : 13} y1={side ? 4 : 12} x2={side ? 20 : 27} y2={side ? 18 : 12} />
      <circle cx={20} cy={side ? 23.5 : 25.5} r={2.2} />
    </svg>
  );
}

/** Палец или мышь: подсказки про стрелки и Delete на телефоне не нужны. */
function useCoarse() {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const m = window.matchMedia?.("(pointer: coarse)");
    if (!m) return;
    setCoarse(m.matches);
    const on = () => setCoarse(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return coarse;
}

const inside = (p: Pt, b: SetupPerson["box"]) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
const clampPad = (v: number) => Math.max(-REACH, Math.min(1 + REACH, v));
const inFrame = (p: Pt | null) => !!p && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
const quote = (s: string) => `«${s}»`;
const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} и ${xs[xs.length - 1]}`);

export function SetupStep({ frame, imageUrl, defaultFormat, busy, error, onSubmit }: Props) {
  const W = frame.width || 1280;
  const H = frame.height || 720;
  const svgRef = useRef<SVGSVGElement>(null);
  const handles = useRef<Partial<Record<KeyId, SVGCircleElement | null>>>({});
  const [box, setBox] = useState<[number, number]>([0, 0]); // размер svg на экране
  const [format, setFormat] = useState<Format>(defaultFormat);
  const [me, setMe] = useState<Mark | null>(null);
  const [partner, setPartner] = useState<Mark | null>(null);
  const guess = useMemo(() => fromGuess(frame.court_guess), [frame.court_guess]);
  const [mode, setMode] = useState<CameraMode>(guess?.mode ?? "side");
  const [byMode, setByMode] = useState<Record<CameraMode, Placed>>(() => ({
    side: guess?.mode === "side" ? guess.points : {},
    behind: guess?.mode === "behind" ? guess.points : {},
  }));
  const [skipped, setSkipped] = useState<Record<CameraMode, KeyId[]>>({ side: [], behind: [] });
  const [active, setActive] = useState<KeyId | null>(guess ? null : ORDER.side[0]);
  const [hover, setHover] = useState<KeyId | null>(null);
  const [drag, setDrag] = useState<KeyId | null>(null);
  const [focusKey, setFocusKey] = useState<KeyId | null>(null);
  const [touched, setTouched] = useState(false);
  const [imgError, setImgError] = useState(false);
  const coarse = useCoarse();
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<"who" | "court">("who");
  // ошибку сервера прячем, как только пользователь поправил разметку
  const [showError, setShowError] = useState(false);
  useEffect(() => setShowError(!!error), [error]);
  useEffect(() => setShowError(false), [byMode, me, partner, format, mode]);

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

  // точку, поставленную с клавиатуры, сразу делаем текущей, чтобы двигать ее стрелками
  useEffect(() => {
    if (!focusKey) return;
    handles.current[focusKey]?.focus();
    setFocusKey(null);
  }, [focusKey]);

  const placed = byMode[mode];
  const placedKeys = ORDER[mode].filter((k) => placed[k]);
  const courtPts = placedKeys.map((k) => KEY_POINTS[k] as Pt);
  const imgPts = placedKeys.map((k) => placed[k]!);
  const problem: PointsProblem | null = placedKeys.length >= 4 ? courtPointsProblem(courtPts, imgPts) : null;
  const Hm = placedKeys.length >= 4 && !problem ? homographyN(courtPts, imgPts) : null;
  const front = Hm ? frontSign(Hm, courtPts) : 1;
  const enough = !!Hm;
  const skippedSet = new Set(skipped[mode]);
  const suggestNext = (pl: Placed) => nextKey(mode, new Set(ORDER[mode].filter((k) => pl[k])), skippedSet);

  const toPx = (p: Pt) => [p[0] * W, p[1] * H] as const;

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

  // ---- игроки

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
      return;
    }
    if (format === "doubles" && !partner) {
      setPartner(mark);
      return;
    }
    setNote("Чтобы отметить другого игрока, сначала снимите отметку: нажмите на нее еще раз");
  }

  function personKey(i: number, e: KeyboardEvent) {
    if (phase !== "who" || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    const pp = frame.people[i];
    assign({ at: pp.foot, foot: pp.foot, person: i });
  }

  // ---- точки корта

  function setPoints(update: (pl: Placed) => Placed) {
    setTouched(true);
    setByMode((b) => ({ ...b, [mode]: update(b[mode]) }));
  }

  function place(k: KeyId, p: Pt) {
    const pl = { ...placed, [k]: p };
    setPoints(() => pl);
    setSkipped((s) => ({ ...s, [mode]: s[mode].filter((q) => q !== k) }));
    // следующую точку предлагаем, только пока их не хватает
    const keys = ORDER[mode].filter((q) => pl[q]);
    const ok = keys.length >= 4 && !courtPointsProblem(keys.map((q) => KEY_POINTS[q] as Pt), keys.map((q) => pl[q]!));
    setActive(ok ? null : suggestNext(pl));
  }

  function tapFrame(e: React.MouseEvent<SVGSVGElement>) {
    if (drag !== null) return;
    const p = svgPoint(e.clientX, e.clientY);
    if (!p) return;
    if (phase === "who") {
      if (!inFrame(p)) return;
      // самый маленький из найденных прямоугольников под пальцем
      let best: number | null = null;
      frame.people.forEach((pp, i) => {
        if (!inside(p, pp.box)) return;
        const area = (b: SetupPerson["box"]) => (b[2] - b[0]) * (b[3] - b[1]);
        if (best === null || area(pp.box) < area(frame.people[best].box)) best = i;
      });
      assign(best === null ? { at: p, foot: p, person: null } : { at: p, foot: frame.people[best].foot, person: best });
      return;
    }
    if (active && !placed[active]) {
      place(active, [clampPad(p[0]), clampPad(p[1])]);
      return;
    }
    // точка уже стоит: нажатие мимо снимает выбор
    if (active) setActive(enough ? null : suggestNext(placed));
  }

  function pick(k: KeyId) {
    setActive(k);
    setNote("");
  }

  function schemeKey(k: KeyId, e: KeyboardEvent) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    pick(k);
    // с клавиатуры на кадр не нажать: ставим точку в середину кадра, дальше ее двигают стрелки
    if (!placed[k]) {
      setPoints((pl) => ({ ...pl, [k]: [0.5, 0.5] }));
      setFocusKey(k);
    } else setFocusKey(k);
  }

  function skip() {
    if (!active) return;
    const s = new Set(skippedSet).add(active);
    setSkipped((x) => ({ ...x, [mode]: [...s] }));
    setActive(nextKey(mode, new Set(placedKeys), s));
  }

  function remove(k: KeyId) {
    const pl = { ...placed };
    delete pl[k];
    setPoints(() => pl);
    // точку убирают, когда она не нужна: предлагаем другую, а эту можно снова выбрать на схеме
    const keys = new Set(ORDER[mode].filter((q) => pl[q]));
    setActive(nextKey(mode, keys, new Set(skippedSet).add(k)) ?? k);
  }

  function reset() {
    setPoints(() => ({}));
    setSkipped((s) => ({ ...s, [mode]: [] }));
    setActive(ORDER[mode][0]);
  }

  function switchMode(m: CameraMode) {
    if (m === mode) return;
    setMode(m);
    setNote("");
    const pl = byMode[m];
    const keys = ORDER[m].filter((k) => pl[k]);
    setActive(keys.length >= SUGGESTED ? null : nextKey(m, new Set(keys), new Set(skipped[m])));
  }

  function handleDown(k: KeyId, e: RPointerEvent<SVGCircleElement>) {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    setActive(k);
    setDrag(k);
  }
  function handleMove(k: KeyId, e: RPointerEvent<SVGCircleElement>) {
    if (drag !== k) return;
    const p = svgPoint(e.clientX, e.clientY);
    if (!p) return;
    setPoints((pl) => ({ ...pl, [k]: [clampPad(p[0]), clampPad(p[1])] }));
  }
  function handleUp() {
    if (drag === null) return;
    // click после отпускания не должен ставить новую точку
    window.setTimeout(() => setDrag(null), 0);
  }
  function handleKey(k: KeyId, e: KeyboardEvent) {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(k);
      return;
    }
    if (e.key === "Escape") {
      setActive(null);
      return;
    }
    const step = e.shiftKey ? 0.02 : 0.003;
    const d: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    setActive(k);
    setPoints((pl) => {
      const c = pl[k];
      return c ? { ...pl, [k]: [clampPad(c[0] + v[0]), clampPad(c[1] + v[1])] } : pl;
    });
  }

  // ---- разметка поверх кадра

  const lines = Hm ? courtLines().map(([a, b]) => ({ seg: clipSegment(Hm, front, a, b, BOX), net: a[0] === COURT.net && b[0] === COURT.net })) : [];

  // наша половина та, где стою я (по точке между стоп); «первая» половина корта x < 6.7
  const Hi = Hm && invert(Hm);
  const meCourt = Hi && me ? applyH(Hi, me.foot) : null;
  const oursFirst = meCourt ? meCourt[0] < COURT.net : null;
  const halfPoly = (x0: number, x1: number): Pt[] => [[x0, 0], [x0, COURT.width], [x1, COURT.width], [x1, 0]];
  const ours = Hm && oursFirst !== null ? clipPolygon(Hm, front, oursFirst ? halfPoly(0, COURT.net) : halfPoly(COURT.net, COURT.length), [0, 0, 1, 1]) : [];
  function labelAt(x: number): Pt | null {
    if (!Hm) return null;
    for (const y of [COURT.width / 2, COURT.width * 0.3, COURT.width * 0.7, COURT.width * 0.12, COURT.width * 0.88]) {
      const c: Pt = [x, y];
      if (front * (Hm[6] * c[0] + Hm[7] * c[1] + Hm[8]) <= 0) continue;
      const p = applyH(Hm, c);
      if (p && p[0] > 0.04 && p[0] < 0.96 && p[1] > 0.06 && p[1] < 0.96) return p;
    }
    return null;
  }
  const firstLabel = oursFirst === null ? null : labelAt(COURT.net / 2);
  const secondLabel = oursFirst === null ? null : labelAt(COURT.net * 1.5);

  // ---- тексты

  const names = (idx: number[]) => listOf(idx.map((i) => quote(keyLabel(mode, placedKeys[i]))));
  const problemText = (p: PointsProblem): string => {
    if (p.kind === "court-line") return `${p.points.length ? names(p.points) + " лежат" : "Точки лежат"} на одной линии корта. Добавьте точку с другой линии: выберите ее на схеме`;
    if (p.kind === "img-line") return `${p.points.length ? "На кадре " + names(p.points) + " стоят" : "Точки стоят"} на одной прямой, а на корте нет. Проверьте, что каждая точка на своем месте`;
    if (p.kind === "twisted") return `Точки перепутались: ${p.points.length ? names(p.points) + " не на своем месте" : "проверьте их"}. Сверьтесь со схемой`;
    if (p.kind === "outlier") return `${names(p.points)} не сходится с остальными точками. Поправьте ее или уберите`;
    return "Одна точка корта отмечена дважды";
  };
  const need = placedKeys.length < SUGGESTED;
  const activePlaced = !!(active && placed[active]);
  const hint =
    phase === "who"
      ? !me
        ? frame.people.length
          ? "Нажмите на себя. Найденных игроков мы обвели пунктиром"
          : "Нажмите на себя на кадре"
        : format === "doubles" && !partner
          ? "Теперь на партнера. Если его не видно, жмите «Дальше»"
          : "Готово. Дальше отметим корт"
      : problem
        ? problemText(problem)
        : active && !activePlaced
          ? "Найдите на кадре точку, которая горит на схеме, и нажмите на нее"
          : need && !active
            ? "Не хватает точек. Выберите на схеме любую точку, которую видно на кадре"
            : activePlaced
              ? coarse
                ? "Тяните точку пальцем, пока линии не лягут на разметку"
                : "Тяните точку мышью. Стрелки двигают точнее, Delete убирает"
              : guess && !touched
                ? "Корт мы нашли сами. Проверьте, что линии легли на разметку, и поправьте точки, если нет"
                : "Линии должны лечь на разметку корта. Если не легли, потяните точки или добавьте еще одну со схемы";
  const hintTone = phase === "court" && problem ? "error" : undefined;

  function submit() {
    if (!me || !Hm) return;
    const pts = placedKeys.map((k) => ({ court: KEY_POINTS[k] as Pt, img: placed[k]!.map((v) => +v.toFixed(5)) as Pt }));
    onSubmit({
      format,
      me: me.at,
      partner: format === "doubles" && partner ? partner.at : null,
      court_points: flipForMe(pts, me.foot),
      court: null,
      names: null,
    });
  }

  // Игроков отмечаем на кадре во весь размер, точки корта ставим на кадре с полем вокруг
  const pad = phase === "court" ? PAD : 0;
  // svg может быть ограничен по высоте: тогда масштаб задает меньшая из сторон
  const px = box[0] && box[1] ? Math.max((W * (1 + 2 * pad)) / box[0], (H * (1 + 2 * pad)) / box[1]) : 1; // единиц кадра в пикселе экрана
  const r = 8 * px; // видимый радиус точки, 8 пикселей экрана
  const hit = 22 * px; // зона касания 44 пикселя
  const font = 13 * px;
  const vb = `${-pad * W} ${-pad * H} ${W * (1 + 2 * pad)} ${H * (1 + 2 * pad)}`;
  const roleOf = (i: number) => (me?.person === i ? "me" : partner?.person === i ? "partner" : "");
  const shown = active ?? hover;

  return (
    <div className="setup" data-phase={phase}>
      <p className="setup__step muted">{phase === "who" ? "Шаг 1 из 2: игроки" : "Шаг 2 из 2: корт"}</p>
      <div className="setup__work">
        <div className="setup__stage">
          <svg
            ref={svgRef}
            className="setup__svg"
            viewBox={vb}
            role="group"
            aria-label={phase === "who" ? "Кадр из видео. Отметьте себя и партнера" : "Кадр из видео. Поставьте точки корта, как на схеме"}
            onClick={tapFrame}
            data-dragging={drag !== null}
            data-placing={phase === "court" && !!active && !activePlaced}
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
                {ours.length >= 3 && <polygon points={ours.map((p) => toPx(p).join(",")).join(" ")} className="setup__ours" />}
                {lines.map(({ seg, net }, i) =>
                  seg ? <line key={i} x1={seg[0][0] * W} y1={seg[0][1] * H} x2={seg[1][0] * W} y2={seg[1][1] * H} className={net ? "setup__net" : "setup__line"} /> : null,
                )}
                {firstLabel && <text x={firstLabel[0] * W} y={firstLabel[1] * H} fontSize={font} textAnchor="middle" className="setup__half">{oursFirst ? "мы" : "они"}</text>}
                {secondLabel && <text x={secondLabel[0] * W} y={secondLabel[1] * H} fontSize={font} textAnchor="middle" className="setup__half">{oursFirst ? "они" : "мы"}</text>}
              </g>
            )}

            {frame.people.map((pp, i) => {
              const [u1, v1, u2, v2] = pp.box;
              const role = roleOf(i);
              const label = role === "me" ? "Это я" : role === "partner" ? "Партнер" : `Игрок ${i + 1}`;
              return phase === "court" && !role ? null : (
                <g key={i} className="setup__person" data-role={role} {...(phase === "who" ? { role: "button", tabIndex: 0, "aria-pressed": !!role, "aria-label": `${label}. Нажмите, чтобы ${role ? "снять отметку" : "отметить"}` } : { "aria-hidden": true })} onKeyDown={(e) => personKey(i, e)}>
                  <rect x={u1 * W} y={v1 * H} width={(u2 - u1) * W} height={(v2 - v1) * H} rx={4 * px} className="setup__box" />
                  {role && (
                    <text x={((u1 + u2) / 2) * W} y={v1 * H - 6 * px} fontSize={font} textAnchor="middle" className="setup__tag">{label}</text>
                  )}
                </g>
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

            {phase === "court" &&
              placedKeys.map((k) => {
                const c = placed[k]!;
                const [x, y] = toPx(c);
                const on = active === k;
                const bad = !!problem && problem.points.some((i) => placedKeys[i] === k);
                return (
                  <g key={k} className="setup__corner" data-key={k} data-active={on} data-hover={hover === k} data-bad={bad} data-out={!inFrame(c)}>
                    <circle
                      ref={(el) => { handles.current[k] = el; }}
                      cx={x} cy={y} r={hit} className="setup__hit"
                      role="button" tabIndex={0} aria-pressed={on}
                      aria-label={`${keyLabel(mode, k)}. Стрелки двигают точку, Delete убирает`}
                      onPointerDown={(e) => handleDown(k, e)} onPointerMove={(e) => handleMove(k, e)} onPointerUp={handleUp} onPointerCancel={handleUp}
                      onPointerEnter={() => setHover(k)} onPointerLeave={() => setHover((h) => (h === k ? null : h))}
                      onFocus={() => setActive(k)}
                      onClick={(e) => e.stopPropagation()} onKeyDown={(e) => handleKey(k, e)}
                    />
                    <circle cx={x} cy={y} r={on ? r * 1.25 : r} className="setup__dot" />
                    {on && (
                      <text x={x} y={y - r * 2.2} fontSize={font} textAnchor={c[0] < 0.15 ? "start" : c[0] > 0.85 ? "end" : "middle"} className="setup__tag">{keyLabel(mode, k)}</text>
                    )}
                  </g>
                );
              })}
          </svg>
        </div>

        {phase === "court" && (
          <div className="setup__panel">
            <div className="setup__cam">
              <span className="setup__label" id="setup-cam">Где стоял телефон</span>
              <div className="setup__cams" role="group" aria-labelledby="setup-cam">
                {MODES.map((m) => (
                  <button key={m.id} type="button" className="setup__cam-btn" aria-pressed={mode === m.id} onClick={() => switchMode(m.id)}>
                    <CamIcon mode={m.id} /> {m.label}
                  </button>
                ))}
              </div>
            </div>
            <Scheme mode={mode} placed={placed} skipped={skippedSet} active={shown} bad={problem ? problem.points.map((i) => placedKeys[i]) : []} onPick={pick} onKey={schemeKey} />
            <p className="setup__now" aria-live="polite">
              {active ? (
                <>
                  <span className="setup__count">{activePlaced ? "Стоит на кадре" : need ? `Точка ${placedKeys.length + 1} из ${SUGGESTED}` : "Еще одна точка"}</span>
                  <span className="setup__key">{keyLabel(mode, active)}</span>
                  {!activePlaced && keyTip(active) && <span className="setup__tip">{keyTip(active)}</span>}
                </>
              ) : (
                <>
                  <span className="setup__count">Точек на кадре: {placedKeys.length}</span>
                  <span className="setup__key">{enough ? "Корт размечен" : "Выберите точку на схеме"}</span>
                </>
              )}
            </p>
            <div className="setup__tools">
              {active && !activePlaced && (
                <button type="button" className="btn btn--quiet btn--sm" onClick={skip}>
                  <EyeSlash size={18} aria-hidden="true" /> Не видно на кадре
                </button>
              )}
              {active && activePlaced && (
                <button type="button" className="btn btn--quiet btn--sm" onClick={() => remove(active)}>
                  <Trash size={18} aria-hidden="true" /> Убрать точку
                </button>
              )}
              {(placedKeys.length > 0 || skipped[mode].length > 0) && (
                <button type="button" className="btn btn--quiet btn--sm" onClick={reset}>
                  <ArrowCounterClockwise size={18} aria-hidden="true" /> Заново
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <p className="setup__hint" aria-live="polite" data-tone={hintTone}>{note || hint}</p>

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
          {error && showError && <p className="field__help field__help--error" role="alert">{error}</p>}
          <div className="upload__actions setup__actions">
            <button type="button" className="btn btn--quiet" onClick={() => setPhase("who")} disabled={busy}>
              <ArrowLeft size={18} aria-hidden="true" /> Игроки
            </button>
            <button type="button" className="btn btn--primary" disabled={!me || !enough || busy} aria-busy={busy} onClick={submit}>
              {busy ? "Отправляем" : "Начать разбор"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Схема корта рядом с кадром: камера снизу, как на кадре. Точки — кнопки: какую ставить сейчас, видно по подсветке. */
/**
 * Куда нажимать на схеме: круг вокруг точки. Угол и задняя линия подачи стоят в 76 см друг от друга,
 * поэтому у близких соседей круги раздвигаем в разные стороны, чтобы они не перекрывались.
 */
function spotHits(pos: Pt[], r = 0.95): { c: Pt; r: number }[] {
  return pos.map((p, i) => {
    let d = Infinity;
    let q = p;
    pos.forEach((o, j) => {
      const e = Math.hypot(o[0] - p[0], o[1] - p[1]);
      if (j !== i && e < d) [d, q] = [e, o];
    });
    if (d >= 2 * r) return { c: p, r };
    const shift = Math.min(0.5, r - d / 2);
    const c: Pt = [p[0] + ((p[0] - q[0]) / d) * shift, p[1] + ((p[1] - q[1]) / d) * shift];
    return { c, r: Math.min(r, d / 2 + shift) };
  });
}

function Scheme({ mode, placed, skipped, active, bad, onPick, onKey }: {
  mode: CameraMode;
  placed: Placed;
  skipped: Set<KeyId>;
  active: KeyId | null;
  bad: KeyId[];
  onPick: (k: KeyId) => void;
  onKey: (k: KeyId, e: KeyboardEvent) => void;
}) {
  const { length: L, width: Wd, net: N } = COURT;
  const side = mode === "side";
  const m = 0.9;
  const cam = 1.3; // место под телефон снизу
  const [w, h] = side ? [L, Wd] : [Wd, L];
  const vb = `${-m} ${-m} ${w + 2 * m} ${h + m + cam + 0.3}`;
  const s = (p: Pt) => schemeXY(mode, p);
  const netA = s([N, -0.35]);
  const netB = s([N, Wd + 0.35]);
  const camAt: Pt = side ? [N, Wd + cam] : [Wd / 2, L + cam];
  const hits = spotHits(ORDER[mode].map((k) => s(KEY_POINTS[k])));
  return (
    <svg className="setup__scheme" data-mode={mode} viewBox={vb} role="group" aria-label="Схема корта. Выберите точку, которую ставить на кадре">
      <rect x={0} y={0} width={w} height={h} className="setup__scheme-floor" />
      <g className="setup__scheme-lines">
        {courtLines().map(([a, b], i) => {
          const pa = s(a);
          const pb = s(b);
          return <line key={i} x1={pa[0]} y1={pa[1]} x2={pb[0]} y2={pb[1]} />;
        })}
      </g>
      <line x1={netA[0]} y1={netA[1]} x2={netB[0]} y2={netB[1]} className="setup__scheme-net" />
      <rect x={camAt[0] - 0.28} y={camAt[1] - 0.42} width={0.56} height={0.84} rx={0.1} className="setup__scheme-cam" aria-hidden="true" />
      {ORDER[mode].map((k, i) => {
        const [x, y] = s(KEY_POINTS[k]);
        const hit = hits[i];
        const state = placed[k] ? "placed" : skipped.has(k) ? "skipped" : "free";
        const label = `${keyLabel(mode, k)}${placed[k] ? ", стоит на кадре" : skipped.has(k) ? ", не видно" : ""}`;
        return (
          <g key={k} className="setup__spot" data-key={k} data-state={state} data-active={active === k} data-bad={bad.includes(k)}
            role="button" tabIndex={0} aria-pressed={active === k} aria-label={label}
            onClick={() => onPick(k)} onKeyDown={(e) => onKey(k, e)}>
            <circle cx={hit.c[0]} cy={hit.c[1]} r={hit.r} className="setup__spot-hit" />
            {active === k && <circle cx={x} cy={y} r={0.62} className="setup__spot-ring" />}
            <circle cx={x} cy={y} r={0.3} className="setup__spot-dot" />
          </g>
        );
      })}
    </svg>
  );
}
