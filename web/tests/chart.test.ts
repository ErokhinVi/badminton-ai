import { test } from "node:test";
import assert from "node:assert/strict";
import { axis } from "@/components/charts/Charts";
import { fmt } from "@/lib/format";

test("подписи шкалы не повторяются при близких процентах", () => {
  const { ticks, lo, hi } = axis(44.2, 45.1, "%", 0);
  const labels = ticks.map((t) => fmt.num(t, 0));
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(hi - lo >= 10, `диапазон ${lo}..${hi}`);
  assert.ok(lo <= 44.2 && hi >= 45.1);
});

test("проценты не выходят за 0 и 100", () => {
  const a = axis(2, 6, "%", 0);
  assert.ok(a.lo >= 0);
  const b = axis(95, 99, "%", 0);
  assert.ok(b.hi <= 100 && b.lo <= 95);
});

test("секунды с десятыми", () => {
  const { ticks } = axis(4.4, 4.6, "с", 1);
  const labels = ticks.map((t) => fmt.num(t, 1));
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(ticks.length >= 2 && ticks.length <= 7, String(ticks));
});
