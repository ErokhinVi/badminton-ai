import { test } from "node:test";
import assert from "node:assert/strict";
import { fmt } from "@/lib/format";

test("plural: русские формы", () => {
  const f = (n: number) => fmt.plural(n, "розыгрыш", "розыгрыша", "розыгрышей");
  assert.equal(f(1), "розыгрыш");
  assert.equal(f(2), "розыгрыша");
  assert.equal(f(5), "розыгрышей");
  assert.equal(f(11), "розыгрышей");
  assert.equal(f(21), "розыгрыш");
  assert.equal(f(112), "розыгрышей");
  assert.equal(fmt.count(3, "матч", "матча", "матчей"), "3 матча");
});

test("date: ISO-дата без времени не уезжает на день назад", () => {
  assert.equal(fmt.date("2026-12-06"), "6 декабря");
  assert.equal(fmt.date("2026-12-06T19:30:00"), "6 декабря");
});

test("clock: секунды в м:сс и ч:мм:сс", () => {
  assert.equal(fmt.clock(0), "0:00");
  assert.equal(fmt.clock(80), "1:20");
  assert.equal(fmt.clock(65.9), "1:05");
  assert.equal(fmt.clock(3723), "1:02:03");
});

test("duration: длительность словами", () => {
  assert.equal(fmt.duration(80), "1:20");
  assert.equal(fmt.duration(42), "42 с");
});

test("pct: целые проценты, ноль при пустом знаменателе", () => {
  assert.equal(fmt.pct(1, 3), 33);
  assert.equal(fmt.pct(2, 3), 67);
  assert.equal(fmt.pct(5, 0), 0);
});

test("num: запятая как разделитель", () => {
  assert.equal(fmt.num(1.25, 1), "1,3");
  assert.equal(fmt.num(19.3, 0), "19");
});

test("score и games", () => {
  assert.equal(fmt.score([5, 3]), "5:3");
  assert.equal(fmt.score(null), null);
  assert.equal(fmt.games([[21, 17], [18, 21]]), "21:17, 18:21");
});
