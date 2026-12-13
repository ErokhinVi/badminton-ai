"use client"
import { useMemo } from "react"
import { AnalyticsBento } from "@/components/ui/analytics-bento"
import { analyze } from "@/data/insights"
import type { Pair } from "@/data/tracking"
import type { Game } from "@/data/game"
import type { Tactic } from "@/data/coaching"

export type CourtSelection = { role: number; mode: number; area: number; index: number; shot: string }
export const initialCourt: CourtSelection = { role: 0, mode: 0, area: -1, index: -1, shot: "" }
export type CourtControls = {
  court: CourtSelection
  setCourt: (value: CourtSelection) => void
}
export type Filter = (
  ids: number[],
  label: string,
  first?: number,
  at?: { t: number; zone?: number; play?: boolean },
  source?: "court",
) => void
type Props = CourtControls & {
  goToCourt: (v: CourtSelection) => void
  m: Game
  pair?: Pair
  tips: Tactic[]
  open: Filter
  example: boolean
}
export function Stats({ tips, ...props }: Props) {
  const data = props.m.report!
  const summary = useMemo(() => analyze(data, tips), [data, tips])
  return <AnalyticsBento summary={summary} {...props} />
}
