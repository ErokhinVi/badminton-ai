// Заглушка сервера для проверки фронта в режиме API, пока настоящего сервера нет.
// node tests/mock-api.mjs <папка сборки out> [порт]
// Отдает собранный фронт, /api по контракту server/bai/schemas.py и /media с поддержкой Range.
// ВНИМАНИЕ: «полный» отчет ниже (треки, удары, статистика) сгенерирован только для проверки
// интерфейса. Это тестовые данные, в приложение и в public/ они не попадают.
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const OUT = process.argv[2] ?? join(here, "..", "out");
const PORT = Number(process.argv[3] ?? 8000);
const DEMO = join(here, "..", "public", "demo");
const VIDEO = join(DEMO, "m2.mp4");
const SETUP_JPG = process.env.MOCK_SETUP_JPG ?? "/tmp/bai-mock/setup.jpg";
const PREPARE_S = +(process.env.MOCK_PREPARE_S ?? 3);
const SETUP_PEOPLE = process.env.MOCK_SETUP_PEOPLE ?? "/tmp/bai-mock/setup_people.json";
const UPLOAD_BPS = Number(process.env.MOCK_UPLOAD_BPS ?? 4_000_000); // медленный прием, чтобы был виден прогресс
const PROCESS_S = Number(process.env.MOCK_PROCESS_S ?? 8);

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".jpg": "image/jpeg", ".txt": "text/plain", ".woff2": "font/woff2", ".ico": "image/x-icon" };

// ---------- тестовый отчет ----------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const COURT = { length: 13.4, width: 6.1, net: 6.7 };
function zoneOf([x, y], half) {
  const depth = half === "us" ? COURT.net - x : x - COURT.net;
  if (depth < 0 || depth > COURT.net || y < 0 || y > COURT.width) return null;
  return { row: Math.min(2, Math.floor((depth / COURT.net) * 3)), col: Math.min(2, Math.floor((y / COURT.width) * 3)) };
}
const grid = () => ({ rows: 3, cols: 3, counts: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], total: 0 });

function testReport(base) {
  const r = rng(7);
  const rallies = base.rallies.map((x) => ({ ...x }));
  const lost = grid();
  const won = grid();
  for (const ra of rallies) {
    if (ra.t1 > 170 || ra.id === 3) continue; // розыгрыш 3 оставляем без трека: проверка «пустой трек = ничего»
    const track = [];
    const shots = [];
    let t = ra.t0 + 0.3;
    let side = ra.server ?? "us";
    while (t < ra.t1 - 0.4) {
      const dur = 0.7 + r() * 0.6;
      const u0 = side === "us" ? 0.75 + r() * 0.15 : 0.15 + r() * 0.2;
      const u1 = side === "us" ? 0.15 + r() * 0.2 : 0.7 + r() * 0.15;
      const seg = [];
      for (let s = 0; s <= dur; s += 1 / 30) {
        const k = s / dur;
        seg.push({ t: +(t + s).toFixed(3), u: +(u0 + (u1 - u0) * k).toFixed(4), v: +(0.55 - 0.35 * Math.sin(Math.PI * k)).toFixed(4) });
      }
      track.push(seg);
      shots.push({ t: +t.toFixed(2), hitter: side === "us" ? (r() < 0.5 ? "me" : "partner") : r() < 0.85 ? (r() < 0.5 ? "opp1" : "opp2") : null, side, at: r() < 0.85 ? [+(side === "us" ? 1 + r() * 5 : 7.5 + r() * 5).toFixed(2), +(0.4 + r() * 5.3).toFixed(2)] : null });
      t += dur + 0.12; // разрыв между отрезками: их нельзя соединять
      side = side === "us" ? "them" : "us";
    }
    ra.track = track;
    ra.shots = shots;
    if (ra.end_kind === "in" && ra.winner) {
      const half = ra.winner === "them" ? "us" : "them";
      ra.landing = half === "us" ? [+(0.3 + r() * 6.2).toFixed(2), +(0.3 + r() * 5.5).toFixed(2)] : [+(7 + r() * 6.2).toFixed(2), +(0.3 + r() * 5.5).toFixed(2)];
      const z = zoneOf(ra.landing, half);
      const g = half === "us" ? lost : won;
      g.counts[z.row][z.col]++;
      g.total++;
    }
  }
  const known = rallies.filter((x) => x.winner);
  const w = known.filter((x) => x.winner === "us").length;
  const ids = (f) => rallies.filter(f).map((x) => x.id);
  return {
    ...base,
    rallies,
    stats: {
      points_won: w,
      points_lost: known.length - w,
      by_end: {
        our_winner: ids((x) => x.winner === "us" && x.end_kind === "in").length,
        their_error_net: ids((x) => x.winner === "us" && x.end_kind === "net").length,
        their_error_out: ids((x) => x.winner === "us" && x.end_kind === "out").length,
        their_winner: ids((x) => x.winner === "them" && x.end_kind === "in").length,
        our_error_net: ids((x) => x.winner === "them" && x.end_kind === "net").length,
        our_error_out: ids((x) => x.winner === "them" && x.end_kind === "out").length,
        unknown: ids((x) => x.end_kind === "unknown" || x.end_kind === "fault").length,
      },
      rally_len_hist: [["1-3", 9, 14], ["4-6", 12, 15], ["7-10", 10, 8], ["11+", 3, 5]],
      serve: { our_serves: 52, won_on_our_serve: 24, their_serves: 58, won_on_their_serve: 22 },
      lost_zones: lost,
      won_zones: won,
      formation: { front_back: 0.38, side_by_side: 0.62 },
      players: [
        { id: "me", name: "A", shots: 211, winners: 14, errors: 19, distance_m: 1834, heat: { rows: 3, cols: 3, counts: [[40, 52, 30], [120, 160, 90], [60, 70, 41]], total: 663 } },
        { id: "partner", name: "B", shots: 198, winners: 11, errors: 16, distance_m: 1712, heat: { rows: 3, cols: 3, counts: [[90, 80, 60], [100, 110, 70], [20, 30, 25]], total: 585 } },
        { id: "opp1", name: "Соперник", shots: 220, winners: 21, errors: 12, distance_m: 1901, heat: { rows: 3, cols: 3, counts: [[30, 40, 20], [110, 130, 100], [70, 80, 60]], total: 640 } },
        { id: "opp2", name: "Соперница", shots: 190, winners: 9, errors: 15, distance_m: 1650, heat: { rows: 3, cols: 3, counts: [[60, 70, 50], [90, 120, 80], [30, 30, 20]], total: 550 } },
      ],
    },
    insights: [
      { key: "net-errors", value: `${ids((x) => x.winner === "them" && x.end_kind === "net").length} из ${known.length - w}`, text: "проигранных розыгрышей мы закончили ударом в сетку", detail: "Тестовый вывод для проверки интерфейса.", drill: { name: "Подставка у сетки", how: "Тестовое упражнение.", minutes: 10 }, rally_ids: ids((x) => x.winner === "them" && x.end_kind === "net") },
      { key: "first-rallies", value: "5 из 11", text: "первых розыгрышей мы выиграли", detail: "Тестовый вывод для проверки интерфейса.", drill: null, rally_ids: [1, 2, 4, 6, 9] },
    ],
    model_info: { note: "ТЕСТОВЫЕ ДАННЫЕ заглушки сервера, только для проверки интерфейса" },
  };
}

// ---------- состояние ----------
const sessions = new Map(); // sid -> user
const users = new Map(); // email -> user
const matches = new Map(); // id -> { summary, owner, startedAt?, setup? }
const demo = (id) => JSON.parse(readFileSync(join(DEMO, `${id}.json`), "utf8"));
const EXAMPLES = ["m1", "m2"].map((id) => {
  const d = demo(id);
  d.example = true;
  if (d.video) d.video = { ...d.video, url: `/media/${id}/video.mp4`, poster: "" };
  return d;
});
const summaryOf = (m) => {
  const { video: _v, names: _n, coverage: _c, rallies: _r, stats: _s, insights: _i, model_info: _mi, ...s } = m;
  return s;
};
let seq = 0;

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString("utf8");
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}
function userOf(req) {
  const m = /(?:^|;\s*)bai_session=([^;]+)/.exec(req.headers.cookie ?? "");
  return m ? sessions.get(m[1]) ?? null : null;
}
function sendFile(req, res, file, type) {
  if (!existsSync(file)) return json(res, 404, { detail: "Not Found" });
  const size = statSync(file).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes" });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" });
  createReadStream(file).pipe(res);
}

// матч «в обработке»: прогресс по часам
function refresh(m) {
  if (m.summary.status === "uploading" && Date.now() >= m.readyAt) Object.assign(m.summary, { status: "needs_setup", progress: null, stage: null });
  if (m.summary.status === "processing" || m.summary.status === "queued") {
    const k = (Date.now() - m.startedAt) / 1000 / PROCESS_S;
    if (k < 0.1) Object.assign(m.summary, { status: "queued", progress: null, stage: null });
    else if (k < 1) {
      const stages = ["Готовим видео", "Ищем игроков", "Камера и корт", "Следим за воланом", "Режем на розыгрыши"];
      Object.assign(m.summary, { status: "processing", progress: +Math.min(0.99, k).toFixed(2), stage: stages[Math.min(4, Math.floor(k * 5))] });
    } else if (/ошибк/i.test(m.summary.title)) Object.assign(m.summary, { status: "failed", progress: null, stage: null, error: "Не нашли корт на видео. Проверьте углы корта и попробуйте снова" });
    else Object.assign(m.summary, { status: "ready", progress: null, stage: null });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/\/$/, "") || "/";
  const user = userOf(req);
  try {
    if (p.startsWith("/api/")) {
      if (p === "/api/auth/request-code" && req.method === "POST") {
        const { email } = await readBody(req);
        if (!email || !String(email).includes("@")) return json(res, 422, { detail: [{ msg: "value is not a valid email address" }] });
        return json(res, 200, { dev_code: "123456" });
      }
      if (p === "/api/auth/verify" && req.method === "POST") {
        const { email, code } = await readBody(req);
        if (code !== "123456") return json(res, 400, { detail: "Код не подошел. Проверьте письмо" });
        const u = users.get(email) ?? { id: `u${users.size + 1}`, email, name: "" };
        users.set(email, u);
        const sid = Math.random().toString(36).slice(2);
        sessions.set(sid, u);
        return json(res, 200, u, { "set-cookie": `bai_session=${sid}; Path=/; HttpOnly; SameSite=Lax` });
      }
      if (p === "/api/auth/logout" && req.method === "POST") return json(res, 200, {}, { "set-cookie": "bai_session=; Path=/; Max-Age=0" });
      if (p === "/api/me") {
        if (!user) return json(res, 401, { detail: "Not authenticated" });
        if (req.method === "PATCH") Object.assign(user, { name: String((await readBody(req)).name ?? "") });
        return json(res, 200, user);
      }
      if (p === "/api/progress") return json(res, 404, { detail: "Not Found" });
      if (p === "/api/matches" && req.method === "GET") {
        const own = [...matches.values()].filter((m) => user && m.owner === user.id).map((m) => (refresh(m), m.summary));
        return json(res, 200, [...own, ...EXAMPLES.map(summaryOf)]);
      }
      if (p === "/api/matches" && req.method === "POST") {
        if (!user) return json(res, 401, { detail: "Not authenticated" });
        // принимаем поток медленно, чтобы на фронте был виден процент
        let got = 0;
        let head = "";
        req.on("data", (c) => {
          got += c.length;
          if (head.length < 8192) head += c.toString("utf8");
          req.pause();
          setTimeout(() => req.resume(), (c.length / UPLOAD_BPS) * 1000);
        });
        req.on("aborted", () => {});
        req.on("end", () => {
          const id = `u${++seq}`;
          const title = /name="title"\r\n\r\n([^\r]*)/.exec(head)?.[1] || "Загруженный матч";
          // как настоящий сервер: сначала готовит видео и кадр (uploading), потом ждет разметку
          const summary = { id, title, date: new Date().toISOString().slice(0, 10), format: "doubles", status: "uploading", example: false, progress: 0, stage: "Готовим видео", error: null, poster: null, games: [], won: null, minutes: null };
          matches.set(id, { summary, owner: user.id, readyAt: Date.now() + PREPARE_S * 1000 });
          json(res, 201, summary);
        });
        return;
      }
      const mm = /^\/api\/matches\/([\w-]+)(\/setup)?$/.exec(p);
      if (mm) {
        const [, id, setup] = mm;
        const ex = EXAMPLES.find((e) => e.id === id);
        const m = matches.get(id);
        if (!ex && (!m || !user || m.owner !== user.id)) return json(res, 404, { detail: "Not Found" });
        if (setup && req.method === "GET") {
          if (!m) return json(res, 409, { detail: "Для этого матча нет кадра настройки" });
          refresh(m);
          if (m.summary.status === "uploading") return json(res, 409, { detail: "Видео еще готовится" });
          const det = existsSync(SETUP_PEOPLE) ? JSON.parse(readFileSync(SETUP_PEOPLE, "utf8")) : { width: 1280, height: 720, people: [] };
          return json(res, 200, { frame_url: `/media/${id}/setup.jpg`, t: 30, width: det.width, height: det.height, people: det.people.map(({ box, foot }) => ({ box, foot })), court_guess: null });
        }
        if (setup && req.method === "POST") {
          const body = await readBody(req);
          // как на сервере: точки корта (4 и больше) или старые 4 угла
          const pts = body.court_points;
          if (!body.me) return json(res, 422, { detail: [{ msg: "field required" }] });
          if (pts != null && (!Array.isArray(pts) || pts.length < 4 || pts.some((q) => !q?.court || !q?.img))) return json(res, 422, { detail: "Нужно не меньше 4 точек корта" });
          if (pts == null && (!body.court || body.court.length !== 4)) return json(res, 422, { detail: "Отметьте корт: нужно не меньше 4 точек корта на кадре" });
          m.setup = body;
          m.startedAt = Date.now();
          Object.assign(m.summary, { status: "queued", format: body.format, error: null });
          return json(res, 200, m.summary);
        }
        if (req.method === "DELETE") {
          matches.delete(id);
          return json(res, 204);
        }
        if (ex) return json(res, 200, ex);
        refresh(m);
        if (m.summary.status !== "ready") return json(res, 200, m.summary);
        const base = testReport(EXAMPLES[1]);
        return json(res, 200, { ...base, ...m.summary, video: { ...EXAMPLES[1].video, url: `/media/${id}/video.mp4` }, example: false, games: base.games, won: base.won, minutes: base.minutes });
      }
      return json(res, 404, { detail: "Not Found" });
    }
    if (p.startsWith("/media/")) {
      if (p.endsWith("/setup.jpg")) return sendFile(req, res, SETUP_JPG, "image/jpeg");
      if (p.endsWith("/video.mp4") && !p.startsWith("/media/m1/")) return sendFile(req, res, VIDEO, "video/mp4");
      return json(res, 404, { detail: "Not Found" });
    }
    // статика собранного фронта
    let file = normalize(join(OUT, decodeURIComponent(url.pathname)));
    if (!file.startsWith(normalize(OUT))) return json(res, 403, {});
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) file = join(OUT, "404.html");
    return sendFile(req, res, file, TYPES[extname(file)] ?? "application/octet-stream");
  } catch (e) {
    console.error(e);
    json(res, 500, { detail: "Internal" });
  }
});

export { testReport };
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) server.listen(PORT, () => console.log(`mock on :${PORT}, out=${OUT}`));
