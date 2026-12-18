"use client"
import { AnimatedBackground } from "@/components/ui/animated-background"

export function Select({
  labels,
  value,
  onChange,
}: {
  labels: string[]
  value: number
  onChange: (i: number) => void
}) {
  return (
    <div className="options segmented">
      <AnimatedBackground
        value={String(value)}
        className="selectionThumb"
        transition={{ duration: 0.2, ease: "easeInOut" }}
      >
        {labels.map((v, i) => (
          <button
            data-id={String(i)}
            type="button"
            className="pill"
            aria-pressed={i === value}
            key={v}
            onClick={() => onChange(i)}
          >
            {v}
          </button>
        ))}
      </AnimatedBackground>
    </div>
  )
}
