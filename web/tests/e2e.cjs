// Проверка экранов в браузере: node tests/e2e.cjs <static|api|full> <базовый адрес> [папка скриншотов]
// static: статическая сборка (NEXT_PUBLIC_DATA=static), full: та же сборка, но m2 подменен тестовым
// отчетом с треками и статистикой из tests/mock-api.mjs, api: сборка по умолчанию против заглушки сервера.
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");

const [, , MODE = "static", BASE = "http://localhost:4310", SHOTS = "/tmp/shots-app"] = process.argv;
fs.mkdirSync(SHOTS, { recursive: true });
const VIDEO = path.join(__dirname, "..", "public", "demo", "m2.mp4");
const results = [];
let lastPage = null;
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `: ${extra}` : ""}`);
};

async function page(b, w, h, errs) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: w < 768 });
  const p = await ctx.newPage();
  lastPage = p;
  p.on("pageerror", (e) => errs.push(`pageerror ${e.message}`));
  p.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    // ожидаемые ответы: 401 на /api/me у гостя, 404 на /api/progress (ручки нет), 404 видео m1 в демо
    if (/status of 401/.test(t) || /status of 404/.test(t)) return;
    errs.push(`console ${t}`);
  });
  return { ctx, p };
}
const shot = (p, name, full = false) => p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
const settle = (p, ms = 500) => p.waitForTimeout(ms);
const videoTime = (p) => p.evaluate(() => document.querySelector("video")?.currentTime ?? -1);
const canvasInk = (p) =>
  p.evaluate(() => {
    const c = document.querySelector(".player__canvas");
    if (!c || !c.width) return -1;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });

async function waitVideo(p) {
  await p.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 1, null, { timeout: 15000 });
}

async function report(p, tag, mobile) {
  await p.goto(`${BASE}/app/match/?id=m2`, { waitUntil: "networkidle" });
  await waitVideo(p);
  await settle(p, 600);
  await shot(p, `${tag}-report`);
  await shot(p, `${tag}-report-full`, true);

  // клавиатура: фокус на списке, стрелки вниз, Enter
  const first = p.locator(".rrow").first();
  await first.focus();
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("ArrowDown");
  const focused = await p.evaluate(() => document.activeElement?.getAttribute("data-rally"));
  check(`${tag}: стрелки по списку двигают фокус`, focused === "3", `фокус на ${focused}`);
  await p.keyboard.press("Enter");
  await settle(p, 900);
  const t3 = await videoTime(p);
  check(`${tag}: Enter на розыгрыше 3 перематывает к подаче`, t3 >= 50.4 && t3 < 53, `t=${t3.toFixed(2)}`);
  const cur = await p.locator('.rrow[aria-current="true"]').getAttribute("data-rally");
  check(`${tag}: выбранный розыгрыш подсвечен`, cur === "3", `aria-current=${cur}`);

  // клик по розыгрышу 8: перемотка на t0 - 1 = 103
  await p.locator('.rrow[data-rally="8"]').click();
  await settle(p, 700);
  const t8 = await videoTime(p);
  check(`${tag}: клик по розыгрышу 8 перематывает видео`, t8 >= 102.9 && t8 < 106, `t=${t8.toFixed(2)}`);
  const playing = await p.evaluate(() => !document.querySelector("video").paused);
  check(`${tag}: после клика видео играет`, playing);
  await p.evaluate(() => document.querySelector("video").pause());
  return { t8 };
}

async function runStatic(b, full) {
  const errs = [];
  const tag = full ? "full" : "static";
  for (const [w, h, dev] of [[1440, 900, "pc"], [390, 844, "phone"]]) {
    const { ctx, p } = await page(b, w, h, errs);
    const t = `${tag}-${dev}`;
    if (full) {
      const { testReport } = await import(path.join(__dirname, "mock-api.mjs"));
      const base = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public", "demo", "m2.json"), "utf8"));
      const rep = testReport(base);
      await p.route("**/demo/m2.json", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rep) }));
    }
    if (!full) {
      await p.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
      await settle(p);
      await shot(p, `${t}-matches`, true);
      check(`${t}: блок «Примеры» и две карточки`, (await p.locator(".mcard").count()) === 2);
    }
    await report(p, t, dev === "phone");

    if (!full) {
      // пустой трек: на холсте ничего
      for (const id of [2, 5, 9]) {
        await p.locator(`.rrow[data-rally="${id}"]`).click();
        await settle(p, 1200);
        await p.evaluate(() => document.querySelector("video").pause());
        await settle(p, 200);
        const ink = await canvasInk(p);
        check(`${t}: розыгрыш ${id} без трека, холст пустой`, ink === 0, `закрашено ${ink} пикселей`);
      }
      await p.getByRole("tab", { name: "Статистика" }).click();
      await settle(p);
      await shot(p, `${t}-stats`);
      check(`${t}: без stats заглушка`, await p.getByText("Статистики по этому матчу нет").isVisible());
      await p.getByRole("tab", { name: "Советы" }).click();
      await settle(p);
      await shot(p, `${t}-advice`);
      await p.goto(`${BASE}/app/progress/`, { waitUntil: "networkidle" });
      await settle(p, 800);
      await shot(p, `${t}-progress`, true);
      await p.goto(`${BASE}/app/profile/`, { waitUntil: "networkidle" });
      await shot(p, `${t}-profile`);
      await p.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
      await (dev === "phone" ? p.locator(".fab") : p.locator(".topbar__upload")).click();
      await settle(p);
      await shot(p, `${t}-upload-demo`);
      check(`${t}: в демо загрузка недоступна`, await p.getByText("В демо загрузка недоступна").isVisible());
      await p.keyboard.press("Escape");
      await p.goto(`${BASE}/login/`, { waitUntil: "networkidle" });
      await shot(p, `${t}-login`);
      await p.goto(`${BASE}/app/match/?id=m1`, { waitUntil: "networkidle" });
      await settle(p, 1500);
      await shot(p, `${t}-report-m1`);
      check(`${t}: m1 честная плашка про пропуск`, await p.getByText("Пропустили 1:20 в начале: камера стояла боком").isVisible());
    } else {
      // трек есть: в середине розыгрыша 2 на холсте след, в розыгрыше 3 (трек пустой) ничего
      await p.locator('.rrow[data-rally="2"]').click();
      await p.waitForFunction(() => document.querySelector("video").currentTime > 41.3, null, { timeout: 8000 });
      await p.evaluate(() => document.querySelector("video").pause());
      await settle(p, 300);
      const ink2 = await canvasInk(p);
      check(`${t}: розыгрыш 2 с треком, след нарисован`, ink2 > 50, `закрашено ${ink2}`);
      await shot(p, `${t}-track`);
      await p.locator('.rrow[data-rally="3"]').click();
      await p.waitForFunction(() => document.querySelector("video").currentTime > 51.8, null, { timeout: 8000 });
      await p.evaluate(() => document.querySelector("video").pause());
      await settle(p, 300);
      const ink3 = await canvasInk(p);
      check(`${t}: розыгрыш 3 с пустым треком, холст пустой`, ink3 === 0, `закрашено ${ink3}`);
      // до первой точки трека ничего: перемотка на подачу
      await p.evaluate(() => { const v = document.querySelector("video"); v.currentTime = 40.0; });
      await settle(p, 500);
      check(`${t}: до начала полета холст пустой`, (await canvasInk(p)) === 0);

      await p.getByRole("tab", { name: "Статистика" }).click();
      await settle(p, 600);
      await shot(p, `${t}-stats`, true);
      const cell = p.locator(".zones__btn").first();
      const label = await cell.getAttribute("aria-label");
      const n = Number(/: (\d+)/.exec(label ?? "")?.[1]);
      await cell.click();
      await settle(p, 800);
      const rows = await p.locator(".rrow").count();
      check(`${t}: клик по зоне показывает ее розыгрыши`, rows === n, `в клетке ${n}, в списке ${rows}`);
      await shot(p, `${t}-zone-filter`);
      await p.getByRole("tab", { name: "Советы" }).click();
      await settle(p);
      await shot(p, `${t}-advice`, true);
      await p.getByRole("button", { name: /Показать \d+ розыгрыш/ }).first().click();
      await settle(p, 1500);
      const note = await p.locator(".filter-note").count();
      const auto = await p.locator(".player__auto input").isChecked().catch(() => null);
      check(`${t}: совет открывает свои розыгрыши подряд`, note === 1 && (auto === true || dev === "phone"));
      check(`${t}: видео играет первый розыгрыш совета`, await p.evaluate(() => !document.querySelector("video").paused));
      await shot(p, `${t}-advice-play`);
    }
    await ctx.close();
  }
  check(`${tag}: ноль ошибок в консоли`, errs.length === 0, errs.slice(0, 5).join(" | "));
}

async function runApi(b) {
  const errs = [];
  for (const [w, h, dev] of [[1440, 900, "pc"], [390, 844, "phone"]]) {
    const { ctx, p } = await page(b, w, h, errs);
    const t = `api-${dev}`;
    await p.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
    await settle(p, 600);
    await shot(p, `${t}-guest`);
    check(`${t}: гость видит примеры и кнопку входа`, (await p.locator(".mcard").count()) === 2 && (await p.getByRole("link", { name: "Войти" }).first().isVisible()));

    await p.goto(`${BASE}/login/`, { waitUntil: "networkidle" });
    await p.fill("#email", `${dev}@example.org`);
    await p.click("button[type=submit]");
    await p.waitForSelector(".login__dev");
    await shot(p, `${t}-login-code`);
    check(`${t}: подсказка с кодом в режиме разработки`, (await p.locator(".login__dev").innerText()).includes("123456"));
    await p.keyboard.type("123456");
    await p.waitForURL(/\/app\/$/, { timeout: 8000 });
    await settle(p, 800);
    await shot(p, `${t}-empty`, true);
    check(`${t}: первый вход, пустое состояние`, await p.getByText("Загрузите первый матч").isVisible());

    // загрузка с отменой
    await (dev === "phone" ? p.locator(".fab") : p.locator(".topbar__upload")).click();
    await settle(p);
    await shot(p, `${t}-upload-file`);
    check(`${t}: инструкция при первой загрузке`, await p.locator(".upload .guide").isVisible());
    await p.setInputFiles(".drop__input", VIDEO);
    await p.fill("#up-title", "Проверка отмены");
    await p.getByRole("button", { name: "Загрузить", exact: true }).click();
    await p.waitForFunction(() => { const v = Number(document.querySelector(".upload__bar")?.getAttribute("aria-valuenow")); return v > 5 && v < 90; }, null, { timeout: 10000 });
    await shot(p, `${t}-upload-progress`);
    await p.getByRole("button", { name: "Отменить загрузку" }).click();
    await p.waitForSelector("text=Загрузку отменили", { timeout: 5000 });
    check(`${t}: отмена загрузки возвращает к выбору файла`, true);

    // загрузка до конца и разметка
    await p.setInputFiles(".drop__input", VIDEO);
    await p.fill("#up-title", dev === "phone" ? "Тест с ошибкой" : "Четверг, пара");
    await p.getByRole("button", { name: "Загрузить", exact: true }).click();
    await p.waitForSelector(".setup__svg", { timeout: 30000 });
    await p.waitForFunction(() => document.querySelectorAll(".setup__person").length > 0);
    await settle(p, 800);
    await shot(p, `${t}-setup-start`);
    // тап на себя (игрок в красном справа) и на партнера
    await p.locator(".setup__person").nth(0).locator("rect").click();
    await p.locator(".setup__person").nth(1).locator("rect").click();
    await shot(p, `${t}-setup-who`);
    check(`${t}: отмечены я и партнер`, (await p.locator('.setup__person[data-role="me"]').count()) === 1 && (await p.locator('.setup__person[data-role="partner"]').count()) === 1);
    await p.getByRole("button", { name: "Дальше", exact: true }).click();
    await p.waitForSelector(".setup__scheme");
    // доли кадра в координаты экрана через матрицу svg (учитывает вписывание по высоте)
    const at = (u, v) => p.evaluate(([u, v]) => {
      const svg = document.querySelector(".setup__svg");
      const im = svg.querySelector("image");
      const pt = svg.createSVGPoint();
      pt.x = u * +im.getAttribute("width");
      pt.y = v * +im.getAttribute("height");
      const q = pt.matrixTransform(svg.getScreenCTM());
      return [q.x, q.y];
    }, [u, v]);
    const tap = async (u, v) => { const [x, y] = await at(u, v); await p.mouse.click(x, y); await settle(p, 120); };
    const activeKey = () => p.evaluate(() => document.querySelector('.setup__spot[data-active="true"]')?.getAttribute("data-key") ?? null);
    const spot = (k) => p.locator(`.setup__spot[data-key="${k}"]`);
    check(`${t}: по умолчанию камера сбоку у сетки`, (await p.getByRole("button", { name: "Сбоку у сетки" }).getAttribute("aria-pressed")) === "true");
    check(`${t}: на схеме горит первая точка`, (await activeKey()) === "c00");
    await shot(p, `${t}-setup-court-start`);
    // камера сбоку у сетки (вид матча 2): дальний левый угол, задняя линия подачи справа (чуть за краем кадра),
    // ближняя стойка, конец передней линии подачи у ближней боковой
    const SIDE = { c00: [0.32, 0.511], l2_0: [1.0175, 0.786], p0: [0.526, 0.593], pW: [0.128, 0.711], s2_W: [0.235, 0.886] };
    await tap(...SIDE.c00);
    check(`${t}: после точки схема предлагает следующую`, (await activeKey()) === "l2_0");
    const tip = await p.locator(".setup__tip").textContent();
    check(`${t}: подсказка, как не спутать заднюю линию подачи с углом`, /идет через нее дальше/.test(tip || ""), tip);
    await tap(...SIDE.l2_0);
    // нарочно ставим третью точку на ту же дальнюю боковую линию: выбираем ее на схеме, ждем понятную ошибку
    await spot("p0").click();
    check(`${t}: другую точку выбирают на схеме`, (await activeKey()) === "p0");
    await tap(...SIDE.p0);
    check(`${t}: после трех точек схема предлагает четвертую`, (await activeKey()) === "pW");
    await tap(...SIDE.pW);
    await shot(p, `${t}-setup-court-line`);
    const err = await p.locator('.setup__hint[data-tone="error"]').textContent();
    check(`${t}: три точки на одной линии корта: понятная ошибка`, /одной линии корта/.test(err || ""), err);
    check(`${t}: с ошибкой разбор не начать`, await p.getByRole("button", { name: "Начать разбор" }).isDisabled());
    // убираем лишнюю точку и ставим нужную
    await spot("p0").click();
    await p.getByRole("button", { name: "Убрать точку" }).click();
    await spot("s2_W").click();
    await tap(...SIDE.s2_W);
    await settle(p, 300);
    const lines = await p.locator(".setup__court line").count();
    check(`${t}: сетка корта по гомографии нарисована`, lines >= 10, `${lines} линий`);
    // перетаскивание: ближнюю стойку тянем мышью чуть в сторону и обратно
    const handle = p.locator('.setup__corner[data-key="pW"] .setup__hit');
    const bb = await handle.boundingBox();
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await p.mouse.down();
    const [dx, dy] = await at(SIDE.pW[0] + 0.03, SIDE.pW[1] + 0.02);
    await p.mouse.move(dx, dy, { steps: 6 });
    await p.mouse.up();
    const cx = async () => +(await p.locator('.setup__corner[data-key="pW"] .setup__dot').getAttribute("cx"));
    const afterDrag = await cx();
    check(`${t}: точку тянут мышью`, Math.abs(afterDrag - (SIDE.pW[0] + 0.03) * 1280) < 6, String(afterDrag));
    // клавиатура: стрелки двигают выбранную точку
    await handle.focus();
    for (let i = 0; i < 5; i++) await p.keyboard.press("ArrowLeft");
    check(`${t}: стрелки двигают точку`, (await cx()) < afterDrag - 10);
    // вернем точно на место
    const bb2 = await handle.boundingBox();
    await p.mouse.move(bb2.x + bb2.width / 2, bb2.y + bb2.height / 2);
    await p.mouse.down();
    const [bx, by] = await at(...SIDE.pW);
    await p.mouse.move(bx, by, { steps: 4 });
    await p.mouse.up();
    await settle(p, 400);
    await shot(p, `${t}-setup-done`);
    const outside = await p.evaluate(() => [...document.querySelectorAll(".setup__corner .setup__dot")].some((c) => +c.getAttribute("cx") > 1280 || +c.getAttribute("cx") < 0));
    check(`${t}: точка может стоять за краем кадра`, outside);
    check(`${t}: можно начинать разбор`, await p.getByRole("button", { name: "Начать разбор" }).isEnabled());
    await p.getByRole("button", { name: "Начать разбор" }).click();
    await p.waitForSelector(".toast", { timeout: 5000 });
    await settle(p, 400);
    await shot(p, `${t}-queued`);
    await p.waitForSelector(".mstatus__bar", { timeout: 5000 });
    await p.waitForFunction(() => Number(document.querySelector(".mstatus__bar")?.getAttribute("aria-valuenow")) > 10, null, { timeout: 15000 });
    await shot(p, `${t}-processing`);
    check(`${t}: прогресс обновляется опросом`, true);
    if (dev === "phone") {
      await p.waitForSelector(".mstatus__error", { timeout: 20000 });
      await shot(p, `${t}-failed`);
      check(`${t}: ошибка разбора с кнопкой «Попробовать снова»`, await p.getByRole("button", { name: "Попробовать снова" }).isVisible());
      await p.getByRole("button", { name: "Попробовать снова" }).click();
      await p.waitForSelector(".setup__svg", { timeout: 10000 });
      await settle(p, 500);
      await shot(p, `${t}-retry-setup`);
      check(`${t}: «Попробовать снова» открывает разметку`, true);
    } else {
      await p.waitForSelector(".mcard__link >> text=Четверг, пара", { timeout: 20000 });
      await shot(p, `${t}-ready`);
      await p.locator(".mcard__link >> text=Четверг, пара").click();
      await waitVideo(p);
      await settle(p, 800);
      await shot(p, `${t}-report`);
      await p.goto(`${BASE}/app/profile/`, { waitUntil: "networkidle" });
      await p.fill("#pf-name", "Максим");
      await p.getByRole("button", { name: "Сохранить" }).click();
      await p.waitForSelector(".toast");
      await shot(p, `${t}-profile`);
      await p.goto(`${BASE}/app/progress/`, { waitUntil: "networkidle" });
      await settle(p, 800);
      await shot(p, `${t}-progress`);
      check(`${t}: прогресс при одном матче честно пустой`, await p.getByText("Пока готов один").isVisible());
      await p.goto(`${BASE}/app/profile/`, { waitUntil: "networkidle" });
      await p.getByRole("button", { name: "Выйти" }).click();
      await p.waitForURL(`${BASE}/`, { timeout: 8000 });
      check(`${t}: выход ведет на главную`, true);
    }
    await ctx.close();
  }
  check("api: ноль ошибок в консоли", errs.length === 0, errs.slice(0, 5).join(" | "));
}

(async () => {
  const b = await chromium.launch();
  try {
    if (MODE === "api") await runApi(b);
    else await runStatic(b, MODE === "full");
  } catch (e) {
    console.log("FAIL сценарий упал:", e.message.split("\n").slice(0, 3).join(" | "));
    if (lastPage) await lastPage.screenshot({ path: path.join(SHOTS, `${MODE}-crash.png`) }).catch(() => {});
    results.push({ ok: false });
  } finally {
    await b.close();
  }
  const bad = results.filter((r) => !r.ok).length;
  console.log(`${results.length - bad}/${results.length} проверок прошло`);
  process.exit(bad ? 1 : 0);
})();
