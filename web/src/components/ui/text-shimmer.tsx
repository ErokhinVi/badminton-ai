"use client"
// Motion Primitives by ibelick, limited to a single pass on the wordmark.
// https://21st.dev/@ibelick/components/text-shimmer
import React, { useMemo } from "react"
import { motion } from "motion/react"
import { cn } from "@/lib/utils"

export type TextShimmerProps = {
  children: string

  className?: string
  duration?: number
  spread?: number
}

function TextShimmerComponent({
  children,

  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) {
  const dynamicSpread = useMemo(() => {
    return children.length * spread
  }, [children, spread])

  return (
    <motion.span
      className={cn(
        "relative inline-block bg-[length:250%_100%,auto] bg-clip-text",
        "text-transparent bg-no-repeat",
        className,
      )}
      initial={{ backgroundPosition: "100% center" }}
      animate={{ backgroundPosition: "0% center" }}
      transition={{
        duration,
        ease: "linear",
      }}
      style={
        {
          "--spread": `${dynamicSpread}px`,
          backgroundImage: `linear-gradient(90deg, transparent calc(50% - var(--spread)),var(--base-gradient-color),transparent calc(50% + var(--spread))), linear-gradient(var(--base-color), var(--base-color))`,
        } as React.CSSProperties
      }
    >
      {children}
    </motion.span>
  )
}

export const TextShimmer = React.memo(TextShimmerComponent)
