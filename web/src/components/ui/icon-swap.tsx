"use client"

// Adapted from Chánh Đại’s Icon Swap. See public/third-party.txt.
// https://21st.dev/@ncdai/components/icon-swap
import type { AnimatePresenceProps, HTMLMotionProps } from "motion/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

export function IconSwap(props: React.PropsWithChildren<AnimatePresenceProps>) {
  return <AnimatePresence mode="popLayout" initial={false} {...props} />
}

export function IconSwapItem(props: HTMLMotionProps<"span">) {
  return (
    <motion.span
      initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
      exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
      transition={{
        type: "spring",
        duration: 0.3,
        bounce: 0,
      }}
      {...props}
    />
  )
}

export function SwappingIcon({ id, children }: { id: string; children: React.ReactNode }) {
  const reduced = useReducedMotion()
  return (
    <span aria-hidden="true" className="swappingIcon">
      {reduced ? (
        <span>{children}</span>
      ) : (
        <IconSwap>
          <IconSwapItem key={id}>{children}</IconSwapItem>
        </IconSwap>
      )}
    </span>
  )
}
