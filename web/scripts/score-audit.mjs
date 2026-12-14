// Opt-in local comparison. This code never runs in the app. A point can match
// at most one replay, by time alone. A duplicate still counts as a false award.
import assert from "node:assert/strict"

function check(rows) {
  let previous = 0
  for (const { start, end, win } of rows) {
    assert.ok(Number.isFinite(start) && Number.isFinite(end) && start >= previous && end > start)
    assert.ok(typeof win === "boolean" || win === null)
    previous = end
  }
}

function overlap(a, b) {
  const common = Math.min(a.end, b.end) - Math.max(a.start, b.start)
  if (common <= 0) return 0
  const gap = Math.abs(a.start - b.start)
  // Allow for pre-roll or the first stroke being occluded. Do not match
  // a late handback on the strength of a small overlap with the tail.
  const shorter = Math.min(a.end - a.start, b.end - b.start)
  if (gap > 2.2 && (common <= 0.5 || common < 0.55 * shorter || gap >= 5)) return 0
  const total = Math.max(a.end, b.end) - Math.min(a.start, b.start)
  return 1 + (0.65 * common) / total + 0.35 * Math.max(0, 1 - gap / 2.9)
}

function align(points, rows) {
  const scores = Array.from({ length: points.length + 1 }, () => new Float64Array(rows.length + 1))
  for (let i = 1; i <= points.length; i++) {
    for (let j = 1; j <= rows.length; j++) {
      scores[i][j] = Math.max(
        scores[i - 1][j],
        scores[i][j - 1],
        scores[i - 1][j - 1] + overlap(points[i - 1], rows[j - 1]),
      )
    }
  }
  const pairs = new Map()
  let i = points.length
  let j = rows.length
  while (i && j) {
    if (scores[i][j] === scores[i - 1][j]) i--
    else if (scores[i][j] === scores[i][j - 1]) j--
    else pairs.set(--i, --j)
  }
  return pairs
}

export function auditScore(reference, report) {
  const { player, rallies: points } = reference
  const { rallies: rows, scoreTeam } = report
  assert.ok(Number.isInteger(player) && player >= 0)
  assert.ok(report.players.some((p) => p[1] === player), "Unknown reference player")
  assert.ok(!report.edited && !rows.some((r) => r.review))
  assert.ok(scoreTeam?.length || rows.every((r) => r.win === null))
  check(points)
  check(rows)
  const pairs = align(points, rows)
  const used = new Set(pairs.values())
  const totals = {
    awarded: rows.filter((r) => r.win !== null).length,
    correct: 0,
    wrong: 0,
    extra: rows.filter((r, i) => !used.has(i) && r.win !== null).length,
    // An extra clip without a score is a segmentation error, not an extra point.
    unscoredExtra: rows.filter((r, i) => !used.has(i) && r.win === null).length,
    unverified: 0,
    unresolved: 0,
    missed: 0,
    unknown: 0,
  }
  for (const [i, point] of points.entries()) {
    const replay = rows[pairs.get(i)]
    if (point.win === null) {
      totals.unknown++
      if (replay && replay.win !== null) totals.unverified++
    } else if (!replay) totals.missed++
    else if (replay.win === null) totals.unresolved++
    else if ((scoreTeam.includes(player) ? replay.win : !replay.win) === point.win) totals.correct++
    else totals.wrong++
  }
  assert.equal(rows.length, pairs.size + totals.extra + totals.unscoredExtra)
  assert.equal(totals.awarded, totals.correct + totals.wrong + totals.extra + totals.unverified)
  assert.equal(points.length, totals.correct + totals.wrong + totals.unknown + totals.missed + totals.unresolved)
  return totals
}
