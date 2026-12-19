"use client"

import { Accordion } from "@base-ui/react/accordion"
import { Plus } from "lucide-react"
import { useState } from "react"
import { Camera } from "./camera"
import type { Side } from "./camera-turn"

// shadcn/ui Base pattern. A visible first answer doubles as the shooting guide.
export function Guide({ items, film = "/cover", blue = false }: {
  items: readonly (readonly string[])[]
  film?: string
  blue?: boolean
}) {
  const [side, select] = useState<Side>(0)
  const [auto, setAuto] = useState(true)
  const [illustrated, setIllustrated] = useState(true)
  return (
    <section id="help" className="pc-guide" aria-labelledby="help-title" tabIndex={-1}>
      <h2 id="help-title">Съемка и&nbsp;разбор</h2>
      <Accordion.Root className="pc-answers" defaultValue={[0]} multiple
        onTransitionRun={({ propertyName, currentTarget, target }) => {
          // A quick Tab can reach the next control while the answer is moving.
          // Base UI may unmount a closing panel before transitionend bubbles.
          if (propertyName !== "height" || !(target instanceof HTMLElement)) return
          void Promise.allSettled(target.getAnimations().map(motion => motion.finished)).then(() => {
            currentTarget.querySelector<HTMLElement>(":focus-visible")
              ?.scrollIntoView({ block: "nearest", behavior: "smooth" })
          })
        }}>
        {items.map(([question, answer, placement], index) => (
          <Accordion.Item key={question} value={index} className="pc-item">
            <Accordion.Header>
              <Accordion.Trigger className="pc-question">
                {question}
                <Plus aria-hidden size={23} strokeWidth={1.6} />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Panel className="pc-answer"
              render={(props, state) => <div {...props} inert={!state.open} />}>
              <p>{answer}{!illustrated && placement && " " + placement}</p>
              {index === 0 && illustrated && (
                <Camera film={film} blue={blue} side={side} select={select} auto={auto} setAuto={setAuto}
                  unavailable={() => setIllustrated(false)} />
              )}
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion.Root>
      <noscript>
        {items.map(([question, answer, placement], index) => (
          <details className="pc-item" key={question} open={index === 0}>
            <summary className="pc-question">{question}<Plus aria-hidden size={23} strokeWidth={1.6} /></summary>
            <div className="pc-answer"><p>{answer}{placement && " " + placement}</p></div>
          </details>
        ))}
      </noscript>
    </section>
  )
}
