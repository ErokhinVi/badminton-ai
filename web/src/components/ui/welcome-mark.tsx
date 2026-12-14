"use client"

// Motion's shared layout transition keeps a single, scalable mark through both positions.
// https://21st.dev/@motiondotdev/components/motion-layout-animation
import Link from "next/link"
import { AnimatePresence, motion } from "motion/react"
import { useLayoutEffect, useState } from "react"
import { t } from "@/data/ru"
import { BrandMark } from "@/ui/common"
import { TextShimmer } from "./text-shimmer"

type Phase = "intro" | "shine" | "dock" | "skip"

export function WelcomeMark() {
  const [phase, change] = useState<Phase>("intro")
  const intro = phase === "intro" || phase === "shine"
  function skip() {
    document.documentElement.removeAttribute("data-entry")
    change("skip")
  }
  useLayoutEffect(() => {
    if (!intro) return
    if (!document.documentElement.hasAttribute("data-entry")) {
      change("skip")
      return
    }
    try {
      sessionStorage.setItem("potok-welcome", "seen")
    } catch {}
    // A cold layout of the report can drop the first frames of the shimmer.
    // Start on a steady run of frames, without waiting for the video or the network.
    const dock = () => change("dock")
    const deadline = window.setTimeout(dock, 2210)
    let timer: number | undefined
    let previous = -Infinity
    let stableSince = 0
    function ready(now: number) {
      if (now - previous > 45) stableSince = now
      previous = now
      if (now - stableSince < 64) {
        frame = requestAnimationFrame(ready)
        return
      }
      change("shine")
      timer = window.setTimeout(dock, 1030)
    }
    let frame = requestAnimationFrame(ready)
    const motionPreference = matchMedia("(prefers-reduced-motion: reduce)")
    motionPreference.addEventListener("change", skip)
    const listeners = ["wheel", "touchmove", "keydown", "hashchange", "pagehide"] as const
    for (const name of listeners) window.addEventListener(name, skip, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(deadline)
      window.clearTimeout(timer)
      motionPreference.removeEventListener("change", skip)
      for (const name of listeners) window.removeEventListener(name, skip)
    }
  }, [intro])

  return (
    <>
      {phase !== "skip" && (
        <AnimatePresence
          initial={false}
          onExitComplete={() => document.documentElement.removeAttribute("data-entry")}
        >
          {intro && (
            <motion.button
              type="button"
              className="logoBackdrop"
              aria-label="Перейти к разбору"
              onClick={skip}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.32, delay: 0.24, ease: "easeInOut" }}
            />
          )}
        </AnimatePresence>
      )}
      <h1 className="brandSlot">
        <Link
          prefetch={false}
          href="/"
          aria-label={t.brand}
          className={intro ? "logoPosition entering" : "logoPosition"}
        >
          <motion.span
            layout={phase !== "skip"}
            className="brand mainMark"
            transition={{
              layout: phase === "dock" ? { type: "spring", bounce: 0, duration: 0.64 } : { duration: 0 },
            }}
          >
            <BrandMark
              name={
                phase === "shine" ? (
                  <TextShimmer duration={0.96} spread={15}>
                    {t.brand}
                  </TextShimmer>
                ) : undefined
              }
            />
          </motion.span>
        </Link>
      </h1>
    </>
  )
}
