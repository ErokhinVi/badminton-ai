// Юнит-тесты чистой логики фронта: node scripts/test.mjs [фильтр]
// Тесты на TypeScript собираются esbuild во временную папку и запускаются встроенным node --test.
import { build } from "esbuild";
import { readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const filter = process.argv[2] ?? "";
const files = readdirSync(join(root, "tests"))
  .filter((f) => f.endsWith(".test.ts") && f.includes(filter))
  .map((f) => join(root, "tests", f));
if (!files.length) {
  console.error("нет тестов");
  process.exit(1);
}
const out = join(tmpdir(), "bai-web-tests");
rmSync(out, { recursive: true, force: true });
await build({
  entryPoints: files,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  alias: { "@": join(root, "src") },
  logLevel: "warning",
});
const run = spawnSync(process.execPath, ["--test", ...readdirSync(out).map((f) => join(out, f))], { stdio: "inherit" });
process.exit(run.status ?? 1);
