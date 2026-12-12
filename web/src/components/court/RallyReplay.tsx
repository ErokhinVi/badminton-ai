"use client";

import { useEffect, useMemo, useRef } from "react";
import { type PlayerId, type Pt, type Rally } from "@/lib/data";
import { useInView, useReducedMotion } from "@/lib/hooks";
import { Court } from "./Court";
import { SvgLabel } from "./SvgLabel";

const TRAIL = 16;
const FLY_TO_END = 0.8;

type Props = {
  rally: Rally;
  names: Record<PlayerId, string>;
  playing: boolean;
  speed?: number;
  loop?: boolean;
  label: string;
  className?: string;
  onShot?: (i: number) => void;
  onEnd?: () => void;
  /** точки, которые нужно подсветить поверх корта: концы розыгрышей и т.п. */
  marks?: { at: Pt; strong?: boolean }[];
};

const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
const lerp = (a: Pt, b: Pt, k: number): Pt => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];

function stateAt(r: Rally, t: number) {
  const s = r.shots;
  let i = s.length - 1;
  for (let k = 0; k < s.length; k++) {
    if (s[k].t > t) {
      i = k - 1;
      break;
    }
  }
  i = Math.max(0, i);
  const from = s[i];
  const lastT = s[s.length - 1].t;
  const nextT = i < s.length - 1 ? s[i + 1].t : lastT + FLY_TO_END;
  const to: Pt = i < s.length - 1 ? s[i + 1].at : r.end;
  const k = Math.min(1, Math.max(0, (t - from.t) / Math.max(0.01, nextT - from.t)));
  const shuttle = lerp(from.at, to, k);
  const height = Math.sin(Math.PI * k) * (from.type === "clear" || from.type === "lift" ? 1 : 0.45);
  const nextPos = i < s.length - 1 ? s[i + 1].pos : from.pos;
  const players: Partial<Record<PlayerId, Pt>> = {};
  for (const pid of Object.keys(from.pos) as PlayerId[]) {
    const a = from.pos[pid]!;
    const b = nextPos[pid] ?? a;
    players[pid] = lerp(a, b, ease(k));
  }
  return { i, shuttle, height, players, done: t >= lastT + FLY_TO_END };
}

export function RallyReplay({ rally, names, playing, speed = 1, loop = false, label, className, onShot, onEnd, marks }: Props) {
  const reduce = useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const inView = useInView(wrap);
  const shuttleRef = useRef<SVGCircleElement>(null);
  const shadowRef = useRef<SVGCircleElement>(null);
  const trailRefs = useRef<(SVGCircleElement | null)[]>([]);
  const playerRefs = useRef<Partial<Record<PlayerId, SVGGElement | null>>>({});
  const tRef = useRef(0);
  const lastShot = useRef(-1);
  const cbs = useRef({ onShot, onEnd });
  cbs.current = { onShot, onEnd };

  const ids = useMemo(() => Object.keys(rally.shots[0].pos) as PlayerId[], [rally]);

  // новый розыгрыш: с начала
  useEffect(() => {
    tRef.current = 0;
    lastShot.current = -1;
  }, [rally]);

  useEffect(() => {
    const trail: Pt[] = [];
    let lastSample = 0;
    const draw = (t: number) => {
      const st = stateAt(rally, t);
      const sh = shuttleRef.current;
      const sd = shadowRef.current;
      if (sh && sd) {
        sh.setAttribute("cx", String(st.shuttle[0]));
        sh.setAttribute("cy", String(st.shuttle[1] - st.height * 0.6));
        sh.setAttribute("r", String(0.11 + st.height * 0.05));
        sd.setAttribute("cx", String(st.shuttle[0]));
        sd.setAttribute("cy", String(st.shuttle[1]));
        sd.setAttribute("opacity", String(0.35 - st.height * 0.2));
      }
      if (t - lastSample > 0.05 || t < lastSample) {
        if (t < lastSample) trail.length = 0;
        trail.unshift([st.shuttle[0], st.shuttle[1] - st.height * 0.6]);
        trail.length = Math.min(trail.length, TRAIL);
        lastSample = t;
      }
      trailRefs.current.forEach((c, k) => {
        if (!c) return;
        const p = trail[k];
        if (!p) {
          c.setAttribute("opacity", "0");
          return;
        }
        c.setAttribute("cx", String(p[0]));
        c.setAttribute("cy", String(p[1]));
        c.setAttribute("opacity", String(0.55 * (1 - k / TRAIL)));
      });
      for (const pid of ids) {
        const g = playerRefs.current[pid];
        const p = st.players[pid];
        if (g && p) g.setAttribute("transform", `translate(${p[0].toFixed(3)} ${p[1].toFixed(3)})`);
      }
      if (st.i !== lastShot.current) {
        lastShot.current = st.i;
        cbs.current.onShot?.(st.i);
      }
      return st.done;
    };

    if (reduce) {
      const last = rally.shots[rally.shots.length - 1].t + FLY_TO_END;
      draw(last);
      return;
    }
    draw(tRef.current);
    if (!playing || !inView) return;
    let raf = 0;
    let prev = performance.now();
    let held = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      if (held > 0) {
        held -= dt;
        if (held <= 0) {
          tRef.current = 0;
          trail.length = 0;
        }
      } else {
        tRef.current += dt * speed;
        const done = draw(tRef.current);
        if (done) {
          cbs.current.onEnd?.();
          if (loop) held = 1.2;
          else return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [rally, playing, inView, speed, loop, reduce, ids]);

  const path = rally.shots.map((s) => s.at);
  return (
    <div ref={wrap} className={["replay", className].filter(Boolean).join(" ")}>
      <Court label={label}>
        {reduce && (
          <polyline points={[...path, rally.end].map((p) => p.join(",")).join(" ")} className="replay__path" fill="none" strokeWidth={0.035} />
        )}
        {marks?.map((m, k) => (
          <circle key={k} cx={m.at[0]} cy={m.at[1]} r={m.strong ? 0.13 : 0.09} className={m.strong ? "replay__mark replay__mark--strong" : "replay__mark"} />
        ))}
        <circle cx={rally.end[0]} cy={rally.end[1]} r={0.16} className="replay__end" />
        {Array.from({ length: TRAIL }).map((_, k) => (
          <circle key={k} ref={(el) => { trailRefs.current[k] = el; }} r={0.05} className="replay__trail" opacity={0} />
        ))}
        {ids.map((pid) => {
          const ours = pid === "me" || pid === "partner";
          const p0 = rally.shots[0].pos[pid]!;
          const initial = pid === "me" ? "Я" : (names[pid] || "С").slice(0, 1);
          return (
            <g key={pid} ref={(el) => { playerRefs.current[pid] = el; }} transform={`translate(${p0[0]} ${p0[1]})`} className={`replay__player replay__player--${pid}`}>
              <circle r={0.3} className={ours ? "replay__body replay__body--ours" : "replay__body"} strokeWidth={0.05} />
              <SvgLabel x={0} y={0} className="replay__initial" size={0.024}>{initial}</SvgLabel>
            </g>
          );
        })}
        <circle ref={shadowRef} r={0.09} className="replay__shadow" cx={path[0][0]} cy={path[0][1]} />
        <circle ref={shuttleRef} r={0.11} className="replay__shuttle" cx={path[0][0]} cy={path[0][1]} />
      </Court>
    </div>
  );
}
