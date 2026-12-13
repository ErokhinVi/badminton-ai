"use client"
// Adapted from Motion Primitives by ibelick. See public/third-party.txt.
// https://21st.dev/@ibelick/components/animated-tabs
import { cn } from "@/lib/utils"
import { motion, useReducedMotion, type Transition } from "motion/react"
import { Children, cloneElement, useId, type ReactElement, type ComponentProps } from "react"

type Item = ComponentProps<"button"> & { "data-id"?: string }
type AnimatedBackgroundProps = {
  children: ReactElement<Item>[]
  value: string
  className?: string
  transition?: Transition
}

// The active item is controlled, including changes from URL navigation and saved roles.
export function AnimatedBackground({
  children,
  value,
  className,
  transition = { type: "spring", bounce: 0, duration: 0.33 },
}: AnimatedBackgroundProps) {
  const uniqueId = useId()
  const reduced = useReducedMotion()
  return Children.map(children, (child) => {
    const active = child.props["data-id"] === value
    return cloneElement(
      child,
      {
        className: cn("relative inline-flex", child.props.className),
      },
      <>
        {active && (
          <motion.span
            aria-hidden="true"
            layoutId={reduced ? undefined : `background-${uniqueId}`}
            className={cn("absolute inset-0 pointer-events-none", className)}
            transition={reduced ? { duration: 0 } : transition}
          />
        )}
        <span className="relative inline-flex items-center gap-[inherit] z-[1]">{child.props.children}</span>
      </>,
    )
  })
}
