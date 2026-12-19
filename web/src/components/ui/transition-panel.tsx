"use client"
// Adapted from Motion Primitives by ibelick. See public/third-party.txt.
// https://21st.dev/@ibelick/components/transition-panel
import { motion, useReducedMotion, type Variants } from "motion/react"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

const variants: Variants = {
  enter: { opacity: 0.45, y: 3 },
  center: { opacity: 1, y: 0 },
}

// A stable key lets a paused replay keep its decoded frame while hidden.
export function TransitionPanel({
  children,
  className,
  activeIndex,
  hidden = false,
}: {
  children: ReactNode
  className?: string
  activeIndex: number
  hidden?: boolean
}) {
  const reduced = useReducedMotion()
  return (
    <motion.div
      key={activeIndex}
      hidden={hidden}
      inert={hidden}
      className={cn("relative", className)}
      variants={variants}
      transition={{ duration: 0.22, ease: [0.2, 0.65, 0.3, 1] }}
      initial={reduced ? false : "enter"}
      animate={hidden && !reduced ? "enter" : "center"}
    >
      {children}
    </motion.div>
  )
}
