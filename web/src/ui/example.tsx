"use client"

import { useEffect, useRef, useState } from "react"
import type { SampleStart } from "@/components/cover/sample-start"
import type { Game } from "@/data/game"

type Loaded = { game: Game; Report: typeof import("./report").Report }

export function Example({ start }: { start: SampleStart }) {
  const retryButton = useRef<HTMLButtonElement>(null)
  const [sample, set] = useState<Loaded>(),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0)
  useEffect(() => start(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timeout = setTimeout(() => {
      controller.abort()
      fail(true)
    }, 30_000)
    // The sample and its renderer are both requested only after the visitor opens the report.
    const data = fetch("/analysis.json", { signal, cache: attempt ? "reload" : "default" })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.statusText)
        const value: Game = await response.json()
        if (!Array.isArray(value?.report?.rallies) || !value.report.summary || !value.config?.players?.length)
          throw new Error("Missing match data")
        return value
      })
    Promise.all([data, import("./report")])
      .then(([game, { Report }]) => {
        if (signal.aborted) return
        const button = retryButton.current
        if (button && document.activeElement === button)
          button.closest("main")?.querySelector<HTMLElement>(".pc-back")?.focus({ preventScroll: true })
        set({ game, Report })
      })
      .catch(() => {
        if (!signal.aborted) fail(true)
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }), [attempt, start])
  if (sample) return <sample.Report m={sample.game} example />
  // Keep the focused control mounted through another failure.
  if (error || attempt > 0)
    return (
      <div className="row wrap">
        {error ? <p role="alert">Не удалось загрузить пример.</p> : <p role="status">Загружаем разбор…</p>}
        <button
          ref={retryButton}
          type="button"
          aria-disabled={!error}
          className="btn"
          onClick={() => {
            if (!error) return
            fail(false)
            retry((n) => n + 1)
          }}
        >
          Повторить
        </button>
      </div>
    )
  return (
    <p role="status" className="exampleLoading">
      Загружаем разбор…
    </p>
  )
}
