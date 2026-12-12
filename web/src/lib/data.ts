// Тестовые данные прототипа. Все цифры считаются из сгенерированных розыгрышей,
// поэтому вывод «64%» и список его розыгрышей всегда сходятся.

export const COURT = { length: 13.4, width: 6.1, net: 6.7, shortService: 1.98, longServiceDoubles: 0.76, sideSingles: 0.46 };

export type PlayerId = "me" | "partner" | "opp1" | "opp2";
export type Side = "us" | "them";
export type Format = "doubles" | "singles";
export type ShotType = "serve" | "clear" | "drop" | "smash" | "drive" | "net" | "lift";
export type Pt = [number, number];

export type Shot = {
  t: number; // секунда от начала розыгрыша
  hitter: PlayerId;
  type: ShotType;
  at: Pt; // где игрок встретил волан
  pos: Partial<Record<PlayerId, Pt>>;
};

export type Rally = {
  id: number; // номер розыгрыша в матче, с 1
  game: number;
  scoreBefore: [number, number];
  server: Side;
  winner: Side;
  shots: Shot[];
  end: Pt; // где волан упал
  endKind: "in" | "net" | "out";
  duration: number;
};

export type Insight = {
  key: "back-third" | "formation" | "short-rallies" | "receive";
  value: string;
  text: string;
  detail: string;
  drill: { name: string; how: string; minutes: number };
  rallyIds: number[];
};

export type Match = {
  id: string;
  title: string;
  date: string; // ISO
  format: Format;
  names: Record<PlayerId, string>;
  games: [number, number][];
  minutes: number;
  rallies: Rally[];
  insights: Insight[];
  status: "ready" | "processing";
};

// ---------- генератор ----------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const L = COURT.length;
const W = COURT.width;
const N = COURT.net;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

// x своей половины: 0 у нашей задней линии, N у сетки. Для соперника зеркалим.
const toSide = (side: Side, depth: number, y: number): Pt => (side === "us" ? [depth, y] : [L - depth, W - y]);

type Bias = { backThird: number; frontBack: number; receiveWin: number; meanShots: number };

const TEAM: Record<Side, Record<Format, PlayerId[]>> = {
  us: { doubles: ["me", "partner"], singles: ["me"] },
  them: { doubles: ["opp1", "opp2"], singles: ["opp1"] },
};

function pickType(rng: () => number, prev: ShotType | null): ShotType {
  const r = rng();
  if (prev === "smash") return r < 0.55 ? "drive" : r < 0.8 ? "lift" : "net";
  if (prev === "drop" || prev === "net") return r < 0.45 ? "lift" : r < 0.8 ? "net" : "drive";
  if (prev === "lift" || prev === "clear" || prev === "serve") return r < 0.35 ? "smash" : r < 0.65 ? "clear" : r < 0.9 ? "drop" : "drive";
  return r < 0.3 ? "drive" : r < 0.55 ? "lift" : r < 0.75 ? "drop" : r < 0.9 ? "smash" : "net";
}

// глубина точки удара на своей половине в зависимости от того, что прилетело
function depthFor(rng: () => number, incoming: ShotType): number {
  switch (incoming) {
    case "clear":
    case "lift":
      return 0.5 + rng() * 1.6;
    case "smash":
      return 2.2 + rng() * 2.2;
    case "drop":
    case "net":
      return 4.9 + rng() * 1.4;
    case "drive":
      return 3 + rng() * 1.8;
    default:
      return 1.2 + rng() * 2.2;
  }
}

function genRally(
  rng: () => number,
  id: number,
  game: number,
  scoreBefore: [number, number],
  server: Side,
  winner: Side,
  format: Format,
  bias: Bias,
): Rally {
  // длина розыгрыша в ударах
  let n = 1 + Math.floor(-Math.log(1 - rng()) * bias.meanShots);
  if (rng() < 0.12) n = 1 + Math.floor(rng() * 3);
  n = clamp(n, 1, 34);

  const shots: Shot[] = [];
  let t = 0;
  let side: Side = server;
  let prev: ShotType | null = null;
  const serverIdx = (scoreBefore[server === "us" ? 0 : 1] % 2) as 0 | 1;
  const lostDeep = winner === "them" && rng() < bias.backThird;
  const pos: Partial<Record<PlayerId, Pt>> = {};

  for (let i = 0; i < n; i++) {
    const type: ShotType = i === 0 ? "serve" : pickType(rng, prev);
    const team = TEAM[side][format];
    let hitter: PlayerId;
    let at: Pt;
    if (i === 0) {
      hitter = team[format === "doubles" ? serverIdx : 0];
      const right = scoreBefore[server === "us" ? 0 : 1] % 2 === 0;
      at = toSide(side, N - COURT.shortService - 0.3, right ? W * 0.62 : W * 0.38);
    } else {
      const depth = depthFor(rng, prev as ShotType);
      const y = 0.5 + rng() * (W - 1);
      at = toSide(side, depth, y);
      if (format === "doubles") {
        // бьет тот, кто ближе к волану
        const [a, b] = team;
        const pa = pos[a] ?? at;
        const pb = pos[b] ?? at;
        const da = Math.hypot(pa[0] - at[0], pa[1] - at[1]);
        const db = Math.hypot(pb[0] - at[0], pb[1] - at[1]);
        hitter = da <= db ? a : b;
      } else hitter = team[0];
    }

    // расстановка: атака (смэш или укорот из глубины) = «один впереди, другой сзади»
    const depthOf = (p: Pt) => (side === "us" ? p[0] : L - p[0]);
    const attacking = (type === "smash" || type === "drop") && depthOf(at) < 3.4;
    const snapshot: Partial<Record<PlayerId, Pt>> = {};
    for (const s of ["us", "them"] as Side[]) {
      const ids = TEAM[s][format];
      for (const pid of ids) {
        if (pid === hitter) {
          snapshot[pid] = [at[0] + (rng() - 0.5) * 0.3, at[1] + (rng() - 0.5) * 0.3];
          continue;
        }
        if (format === "singles") {
          snapshot[pid] = toSide(s, 3.6 + rng() * 0.6, W / 2 + (rng() - 0.5) * 0.8);
          continue;
        }
        const mate = ids.find((x) => x !== pid)!;
        const mateAt = s === side ? snapshot[hitter] ?? at : undefined;
        if (s === side && attacking) {
          const frontBack = s === "us" ? rng() < bias.frontBack : rng() < 0.7;
          snapshot[pid] = frontBack
            ? toSide(s, 5.2 + rng() * 0.6, W / 2 + (rng() - 0.5) * 1.4)
            : toSide(s, 2.6 + rng() * 0.8, (mateAt ? (s === "us" ? mateAt[1] : W - mateAt[1]) : W / 2) < W / 2 ? W * 0.74 : W * 0.26);
        } else if (s === side && mateAt) {
          const mateY = s === "us" ? mateAt[1] : W - mateAt[1];
          snapshot[pid] = toSide(s, 3.4 + rng() * 0.8, mateY < W / 2 ? W * 0.72 : W * 0.28);
        } else {
          // принимающая сторона: в защите стоят в линию
          const idx = ids.indexOf(pid);
          const base = idx === 0 ? W * 0.3 : W * 0.7;
          snapshot[pid] = toSide(s, 3.3 + rng() * 0.7, base + (rng() - 0.5) * 0.6);
          void mate;
        }
      }
    }
    Object.assign(pos, snapshot);
    shots.push({ t: +t.toFixed(2), hitter, type, at, pos: { ...snapshot } });
    t += type === "clear" || type === "lift" ? 1.25 + rng() * 0.35 : type === "smash" ? 0.6 + rng() * 0.2 : 0.85 + rng() * 0.3;
    prev = type;
    side = side === "us" ? "them" : "us";
  }

  // последний удар сделала сторона lastSide, волан летит на сторону side
  const lastSide: Side = side === "us" ? "them" : "us";
  let end: Pt;
  let endKind: Rally["endKind"];
  if (winner === lastSide) {
    endKind = "in";
    const deep = winner === "them" && lostDeep;
    const depth = deep ? 0.25 + rng() * 1.9 : 2.3 + rng() * 4;
    end = toSide(side, depth, 0.4 + rng() * (W - 0.8));
  } else {
    endKind = rng() < 0.55 ? "net" : "out";
    end = endKind === "net" ? [N + (side === "us" ? -0.05 : 0.05), 0.6 + rng() * (W - 1.2)] : toSide(side, -0.25 - rng() * 0.3, 0.6 + rng() * (W - 1.2));
    // глубокий проигрыш при нашей ошибке тоже бывает: не дотянулись сзади
    if (winner === "them" && lostDeep && lastSide === "us") {
      end = toSide("us", 0.3 + rng() * 1.6, 0.5 + rng() * (W - 1));
      endKind = "in";
    }
  }
  return { id, game, scoreBefore, server, winner, shots, end, endKind, duration: +(t + 0.8).toFixed(1) };
}

function shuffleWinners(rng: () => number, a: number, b: number): Side[] {
  // последняя подача уходит победителю гейма
  const gameWinner: Side = a > b ? "us" : "them";
  const rest: Side[] = [];
  for (let i = 0; i < a - (gameWinner === "us" ? 1 : 0); i++) rest.push("us");
  for (let i = 0; i < b - (gameWinner === "them" ? 1 : 0); i++) rest.push("them");
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [...rest, gameWinner];
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

export function computeInsights(m: Pick<Match, "rallies" | "format" | "names">): Insight[] {
  const r = m.rallies;
  const lost = r.filter((x) => x.winner === "them");
  const deep = lost.filter((x) => x.end[0] < COURT.length / 2 && x.end[0] >= 0 && x.end[0] < N / 3 && x.endKind === "in");
  const out: Insight[] = [];
  out.push({
    key: "back-third",
    value: `${pct(deep.length, lost.length)}%`,
    text: "проигранных розыгрышей заканчиваются у вас в задней трети корта",
    detail: `Это ${deep.length} розыгрышей из ${lost.length} проигранных. Соперники отправляют волан за спину, и вы не успеваете до него вовремя.`,
    drill: { name: "Возврат в центр", how: "Удар с задней линии, два шага к центру, разворот к сетке. Три подхода по десять повторов.", minutes: 12 },
    rallyIds: deep.map((x) => x.id),
  });

  if (m.format === "doubles") {
    let attacks = 0;
    let fb = 0;
    const sideBySide = new Set<number>();
    for (const x of r) {
      for (const s of x.shots) {
        if ((s.hitter === "me" || s.hitter === "partner") && (s.type === "smash" || s.type === "drop") && s.at[0] < 3.4) {
          attacks++;
          const mate = s.hitter === "me" ? "partner" : "me";
          const p = s.pos[mate];
          if (p && p[0] > 4.6) fb++;
          else sideBySide.add(x.id);
        }
      }
    }
    const lostSbs = [...sideBySide].filter((id) => r.find((x) => x.id === id)?.winner === "them");
    out.push({
      key: "formation",
      value: `${pct(fb, attacks)}%`,
      text: `ваших атак с задней линии ${m.names.partner} встречает у сетки`,
      detail: `В остальных ${attacks - fb} атаках вы стояли в линию, и сетку никто не закрывал. После таких атак вы проиграли ${lostSbs.length} розыгрышей.`,
      drill: { name: "Смена позиций в атаке", how: "Один бьет сзади, второй сразу выходит к сетке и закрывает ответ. Пятнадцать минут вдвоем.", minutes: 15 },
      rallyIds: lostSbs,
    });
  } else {
    const short = lost.filter((x) => x.shots.length <= 3);
    out.push({
      key: "short-rallies",
      value: `${pct(short.length, lost.length)}%`,
      text: "проигрышей случаются в первые три удара",
      detail: `Это ${short.length} розыгрышей: подача, прием и первый ответ. Длинные розыгрыши вы выигрываете чаще.`,
      drill: { name: "Первые три удара", how: "Подача, прием и третий удар по схеме. Пять серий по восемь розыгрышей.", minutes: 15 },
      rallyIds: short.map((x) => x.id),
    });
  }

  const onServe = r.filter((x) => x.server === "us");
  const onReceive = r.filter((x) => x.server === "them");
  const sw = pct(onServe.filter((x) => x.winner === "us").length, onServe.length);
  const rw = pct(onReceive.filter((x) => x.winner === "us").length, onReceive.length);
  const weakOnReceive = rw <= sw;
  const weak = weakOnReceive ? onReceive : onServe;
  out.push({
    key: "receive",
    value: `${weakOnReceive ? rw : sw}%`,
    text: weakOnReceive ? `розыгрышей выигрываете на приеме, на своей подаче ${sw}%` : `розыгрышей выигрываете на своей подаче, на приеме ${rw}%`,
    detail: `${weakOnReceive ? "На приеме" : "На своей подаче"} сыграно ${weak.length} розыгрышей, проиграно ${weak.filter((x) => x.winner === "them").length}.`,
    drill: weakOnReceive
      ? { name: "Прием короткой подачи", how: "Пятьдесят приемов с партнером: ответ в сетку или в задние углы, без подъема в середину.", minutes: 10 }
      : { name: "Короткая подача под давлением", how: "Пятьдесят подач в переднюю зону с партнером, который сразу атакует прием.", minutes: 10 },
    rallyIds: weak.filter((x) => x.winner === "them").map((x) => x.id),
  });
  return out;
}

type Seed = {
  id: string;
  title: string;
  date: string;
  format: Format;
  opp: [string, string?];
  games: [number, number][];
  minutes: number;
  seed: number;
  bias: Bias;
  status?: Match["status"];
};

const SEEDS: Seed[] = [
  { id: "m-1210", title: "Четверг, пара с Денисом", date: "2026-12-10T19:30:00", format: "doubles", opp: ["Олег", "Рустам"], games: [[21, 17], [18, 21], [21, 19]], minutes: 64, seed: 1210, bias: { backThird: 0.68, frontBack: 0.41, receiveWin: 0.42, meanShots: 6.2 } },
  { id: "m-1206", title: "Суббота, одиночка с Олегом", date: "2026-12-06T11:00:00", format: "singles", opp: ["Олег"], games: [[19, 21], [21, 15], [21, 18]], minutes: 52, seed: 1206, bias: { backThird: 0.55, frontBack: 0.5, receiveWin: 0.45, meanShots: 7.1 } },
  { id: "m-1203", title: "Среда, пара с Денисом", date: "2026-12-03T20:00:00", format: "doubles", opp: ["Артём", "Илья"], games: [[15, 21], [21, 19], [17, 21]], minutes: 58, seed: 1203, bias: { backThird: 0.66, frontBack: 0.36, receiveWin: 0.4, meanShots: 6 } },
  { id: "m-1126", title: "Четверг, пара с Денисом", date: "2026-11-26T19:30:00", format: "doubles", opp: ["Олег", "Рустам"], games: [[21, 23], [16, 21]], minutes: 41, seed: 1126, bias: { backThird: 0.7, frontBack: 0.33, receiveWin: 0.38, meanShots: 5.8 } },
  { id: "m-1119", title: "Среда, одиночка с Рустамом", date: "2026-11-19T20:00:00", format: "singles", opp: ["Рустам"], games: [[21, 16], [21, 12]], minutes: 37, seed: 1119, bias: { backThird: 0.52, frontBack: 0.5, receiveWin: 0.48, meanShots: 6.6 } },
  { id: "m-1108", title: "Суббота, пара с Денисом", date: "2026-11-08T12:00:00", format: "doubles", opp: ["Артём", "Илья"], games: [[21, 18], [19, 21], [21, 16]], minutes: 61, seed: 1108, bias: { backThird: 0.72, frontBack: 0.3, receiveWin: 0.39, meanShots: 5.9 } },
];

export function buildMatch(s: Seed): Match {
  const rng = mulberry32(s.seed);
  const names: Record<PlayerId, string> = { me: "Вы", partner: s.format === "doubles" ? "Денис" : "", opp1: s.opp[0], opp2: s.opp[1] ?? "" };
  const rallies: Rally[] = [];
  let id = 1;
  let server: Side = "us";
  s.games.forEach(([a, b], gi) => {
    const seq = shuffleWinners(rng, a, b);
    let us = 0;
    let them = 0;
    for (const w of seq) {
      rallies.push(genRally(rng, id++, gi + 1, [us, them], server, w, s.format, s.bias));
      if (w === "us") us++;
      else them++;
      server = w;
    }
    server = a > b ? "us" : "them";
  });
  const base = { rallies, format: s.format, names };
  return { id: s.id, title: s.title, date: s.date, format: s.format, names, games: s.games, minutes: s.minutes, rallies, insights: computeInsights(base), status: s.status ?? "ready" };
}

let cache: Match[] | null = null;
export function sampleMatches(): Match[] {
  if (!cache) cache = SEEDS.map(buildMatch);
  return cache;
}

export function makeProcessingMatch(id: string, title: string, date: string, format: Format): Match {
  const seedNum = Array.from(id).reduce((a, c) => a + c.charCodeAt(0), 0);
  const m = buildMatch({ id, title, date, format, opp: format === "doubles" ? ["Соперник 1", "Соперник 2"] : ["Соперник"], games: [[21, 18], [17, 21], [21, 17]], minutes: 58, seed: seedNum, bias: { backThird: 0.58, frontBack: 0.45, receiveWin: 0.44, meanShots: 6.4 } });
  return { ...m, status: "processing" };
}

// ---------- сводки ----------

export function summary(m: Match) {
  const won = m.rallies.filter((r) => r.winner === "us").length;
  const shots = m.rallies.reduce((a, r) => a + r.shots.length, 0);
  const gamesWon = m.games.filter(([a, b]) => a > b).length;
  return {
    rallies: m.rallies.length,
    won,
    wonPct: pct(won, m.rallies.length),
    avgShots: shots / Math.max(1, m.rallies.length),
    longest: Math.max(...m.rallies.map((r) => r.shots.length)),
    gamesWon,
    matchWon: gamesWon > m.games.length / 2,
  };
}

export const fmt = {
  num: (n: number, digits = 1) => n.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  date: (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }),
  dateShort: (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", ""),
  monthIn: (iso: string) => ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"][new Date(iso).getMonth()],
  weekday: (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { weekday: "long" }),
  plural: (n: number, one: string, few: string, many: string) => {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  },
};

export const SHOT_NAMES: Record<ShotType, string> = {
  serve: "подача",
  clear: "высоко-далекий",
  drop: "укорот",
  smash: "смэш",
  drive: "плоский",
  net: "у сетки",
  lift: "подъем",
};
