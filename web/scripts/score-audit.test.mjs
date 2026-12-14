import assert from "node:assert/strict"
import { test } from "node:test"
import { auditScore } from "./score-audit.mjs"

const row = (start, end, win) => ({ start, end, win })
const expected = { player: 0, rallies: [row(3, 10, true), row(18, 24, false)] }
const report = { players: [[0, 0], [0, 1]], scoreTeam: [0] }

test("time wins over agreement when a rally has been split", () => {
  const rallies = [row(2, 8, false), row(8, 10, true), row(17, 25, false)]
  const before = auditScore(expected, { ...report, rallies })
  assert.equal(before.correct, 1)
  assert.equal(before.wrong, 1)
  assert.equal(before.extra, 1)
  const reversed = auditScore(expected, { ...report, rallies, scoreTeam: [1] })
  assert.deepEqual(reversed, before)
  const opposite = auditScore({ ...expected, player: 1 }, { ...report, rallies, scoreTeam: [1] })
  assert.deepEqual(opposite, before)
})

test("an unknown winner, an omitted point and a handback give different counts", () => {
  const reference = { ...expected, rallies: [...expected.rallies, row(31, 39, null)] }
  const rallies = [row(2, 11, null), row(23.8, 27, true), row(30, 39, false)]
  assert.deepEqual(auditScore(reference, { ...report, rallies }), {
    awarded: 2,
    correct: 0,
    wrong: 0,
    extra: 1,
    unscoredExtra: 0,
    unverified: 1,
    unresolved: 1,
    missed: 1,
    unknown: 1,
  })
})

test("an unscored pause is separate from both a missing result and a false award", () => {
  const rallies = [row(3, 10, true), row(12, 14, null), row(18, 24, null)]
  const trace = auditScore(expected, { ...report, rallies })
  assert.equal(trace.correct, 1)
  assert.equal(trace.unscoredExtra, 1)
  assert.equal(trace.unresolved, 1)
  assert.equal(trace.extra, 0)
  assert.equal(trace.awarded, 1)
  const withBreak = auditScore({ ...expected, rallies }, { ...report, rallies })
  assert.equal(withBreak.unscoredExtra, 0)
  assert.equal(withBreak.unknown, 2)
  assert.equal(withBreak.unresolved, 0)
})

test("keep the team perspective fixed and reject edited observations", () => {
  const detected = { ...report, rallies: expected.rallies }
  assert.equal(auditScore(expected, detected).correct, 2)
  assert.equal(auditScore({ ...expected, player: 1 }, detected).wrong, 2)
  assert.equal(auditScore(expected, { ...report, rallies: [] }).missed, 2)
  assert.throws(() => auditScore(expected, { ...detected, edited: true }))
  assert.throws(() => auditScore({ ...expected, player: 2 }, detected))
  assert.throws(() => auditScore({ player: 0, rallies: [row(3, 0, false)] }, detected))
})
