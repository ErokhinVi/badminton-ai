// Форматтеры для интерфейса: числа, даты, время, счет. Только русский.

const MONTHS_IN = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

/** ISO-дата без времени («2026-12-06») читаем как местную, иначе в западных поясах она уезжает на день назад. */
function toDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(iso);
}

function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(Math.trunc(n)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

const pad = (n: number) => String(n).padStart(2, "0");

function clock(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export const fmt = {
  num: (n: number, digits = 1) => n.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  date: (iso: string) => toDate(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }),
  dateLong: (iso: string) => toDate(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }).replace(/\s?г\.$/, ""),
  dateShort: (iso: string) => toDate(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", ""),
  monthIn: (iso: string) => MONTHS_IN[toDate(iso).getMonth()],
  toDate,
  plural,
  count: (n: number, one: string, few: string, many: string) => `${n} ${plural(n, one, few, many)}`,
  clock,
  /** Короткая длительность: до минуты в секундах, дальше как на часах. */
  duration: (sec: number) => (sec < 60 ? `${Math.round(sec)} с` : clock(sec)),
  pct: (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0),
  score: (s: [number, number] | null | undefined) => (s ? `${s[0]}:${s[1]}` : null),
  games: (g: [number, number][]) => g.map(([a, b]) => `${a}:${b}`).join(", "),
};
