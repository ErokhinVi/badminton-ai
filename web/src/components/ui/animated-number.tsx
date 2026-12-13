"use client"
// Adapted from Motion Primitives by ibelick. See public/third-party.txt.
// https://21st.dev/@ibelick/components/animated-number
import { cn } from "@/lib/utils"
import { motion, useReducedMotion, useSpring, useTransform, type SpringOptions } from "motion/react"
import { useEffect } from "react"
import { number } from "@/data/tracking"

export function AnimatedNumber({
  value,
  className,
  digits = 0,
  springOptions = { bounce: 0, duration: 450 },
}: {
  value: number
  className?: string
  digits?: number
  springOptions?: SpringOptions
}) {
  const reduced = useReducedMotion()
  const spring = useSpring(value, springOptions)
  const display = useTransform(spring, (current) => number(current, digits))
  useEffect(() => {
    if (reduced) spring.jump(value)
    else spring.set(value)
  }, [spring, value, reduced])
  return <motion.span className={cn("tabular-nums", className)}>{display}</motion.span>
}
