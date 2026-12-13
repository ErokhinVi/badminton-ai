// Что рисовать поверх видео. Правило одно: только то, что модель надежно видела.
// Полет волана берем из rally.track текущего розыгрыша, только точки не позже текущего
// времени, с коротким хвостом. Отрезки никогда не соединяем и между ударами ничего не дорисовываем.
import type { Rally, TrackPoint } from "./types";

export const TAIL_S = 0.6;
const EPS = 1e-6; // время приходит дробями, 1.8 - 0.6 не равно 1.2 в точности

export type TrailPoint = TrackPoint & { age: number };

export function visibleSegments(track: TrackPoint[][], t: number, tail = TAIL_S): TrailPoint[][] {
  const out: TrailPoint[][] = [];
  for (const seg of track) {
    const vis: TrailPoint[] = [];
    for (const p of seg) if (p.t <= t + EPS && p.t >= t - tail - EPS) vis.push({ ...p, age: Math.max(0, t - p.t) });
    if (vis.length) out.push(vis);
  }
  return out;
}

/** Розыгрыш, который идет в момент t (вместе с хвостом после конца), или null между розыгрышами. */
export function rallyAt(rallies: Rally[], t: number, tail = TAIL_S): Rally | null {
  for (const r of rallies) if (t >= r.t0 && t <= r.t1 + tail) return r;
  return null;
}

/** Крестик падения: только если падение видели и розыгрыш уже закончился. */
export function showLanding(r: Rally, t: number): boolean {
  return r.landing !== null && t >= r.t1;
}

export type Rect = { x: number; y: number; w: number; h: number };

/** Где внутри элемента лежит картинка видео при object-fit: contain (поля сверху-снизу или по бокам). */
export function contentRect(boxW: number, boxH: number, videoW: number, videoH: number): Rect {
  if (!videoW || !videoH || !boxW || !boxH) return { x: 0, y: 0, w: boxW, h: boxH };
  const k = Math.min(boxW / videoW, boxH / videoH);
  const w = videoW * k;
  const h = videoH * k;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}
