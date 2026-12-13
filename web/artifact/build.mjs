// Сборка прототипа в одну страницу для артефакта claude.ai: node artifact/build.mjs
// React, Lenis и иконки грузятся с CDN, весь код прототипа и стили встраиваются в index.html.
// Шрифты (Sofia Sans Extra Condensed и Golos Text, кириллица и латиница) и кадры примеров
// встраиваются base64: страница не зависит от Google Fonts и от папки public.
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const shim = (f) => join(here, "shims", f);
// Ранняя установка варианта дизайна (как THEME_BOOT в src/lib/theme.ts), чтобы не было вспышки.
const THEME_BOOT_JS = `(function(){try{var ok=["emerald","kort","tablo","klub"];var t=localStorage.getItem("bai-theme");if(t&&t!=="emerald"&&ok.indexOf(t)>=0)document.documentElement.dataset.theme=t;}catch(e){}})();`;

const res = await build({
  entryPoints: [join(here, "main.tsx")],
  bundle: true,
  write: false,
  outdir: join(here, "dist"),
  format: "iife",
  target: "es2020",
  minify: true,
  legalComments: "none",
  jsx: "automatic",
  tsconfig: join(here, "..", "tsconfig.json"),
  define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_BASE_PATH": '""' },
  alias: {
    react: shim("react.ts"),
    "react/jsx-runtime": shim("jsx-runtime.ts"),
    "react-dom/client": shim("react-dom-client.ts"),
    lenis: shim("lenis.ts"),
    "next/link": shim("next-link.tsx"),
    "next/navigation": shim("next-navigation.ts"),
    "@phosphor-icons/react": shim("phosphor.tsx"),
  },
  loader: { ".woff2": "dataurl" },
  logLevel: "warning",
  metafile: true,
});

// Кадры для лендинга лежат в public/examples. В коде пути записаны целиком (components/landing/assets.ts),
// здесь они заменяются на data URI.
const EXAMPLES = ["hero-smash.webp", "m1.webp", "m2.webp"];
let js = res.outputFiles.find((f) => f.path.endsWith(".js")).text;
for (const name of EXAMPLES) {
  const literal = `"/examples/${name}"`;
  if (!js.includes(literal)) throw new Error(`в бандле нет ${literal}: поменялся assets.ts?`);
  const b64 = readFileSync(join(here, "..", "public", "examples", name)).toString("base64");
  js = js.split(literal).join(`"data:image/webp;base64,${b64}"`);
}
const css = res.outputFiles.find((f) => f.path.endsWith(".css")).text;

const PH = "https://unpkg.com/@phosphor-icons/web@2.1.2/src";
const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Badminton AI: прототип</title>
<meta name="claude:search" content="Кликабельный прототип веб-приложения Badminton AI, которое разбирает любительские матчи по бадминтону по видео с телефона. Есть лендинг, вход, список матчей, загрузка видео, отчет с розыгрышами на схеме корта, статистикой и советами, прогресс и профиль. Темный изумрудный фон, золотые акценты, узкий гротеск Sofia Sans Extra Condensed в заголовках и цифрах счета, Golos Text в тексте. В примерах два настоящих матча.">
<meta name="theme-color" content="#051d14">
<link rel="stylesheet" href="${PH}/regular/style.css">
<link rel="stylesheet" href="${PH}/bold/style.css">
<link rel="stylesheet" href="${PH}/fill/style.css">
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<noscript><p style="padding:24px">Прототипу нужен JavaScript.</p></noscript>
<script>window.__BAI_VARIANTS__=true;${THEME_BOOT_JS}</script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/lenis@1.3.28/dist/lenis.min.js"></script>
<script>${js.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>
`;

for (const f of Object.keys(res.metafile.inputs)) if (f.includes("node_modules")) console.log("bundled from node_modules:", f);
mkdirSync(join(here, "dist"), { recursive: true });
writeFileSync(join(here, "dist", "index.html"), html);
console.log(`artifact/dist/index.html: ${(html.length / 1024).toFixed(0)} KB (js ${(js.length / 1024).toFixed(0)} KB, css ${(css.length / 1024).toFixed(0)} KB)`);
