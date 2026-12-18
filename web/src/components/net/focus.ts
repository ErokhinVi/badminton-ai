import type { KeyboardEvent, PointerEvent } from "react"

// Some browsers keep the pointer modality after a keyboard arrow moves
// focus programmatically inside a Base UI composite. Retain the ring
// until the next pointer gesture, without interfering with navigation.
export const keyboardNavigation = {
  onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
    if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End")
      e.currentTarget.dataset.keyboard = "true"
  },
  onPointerDownCapture(e: PointerEvent<HTMLElement>) {
    delete e.currentTarget.dataset.keyboard
  },
}
