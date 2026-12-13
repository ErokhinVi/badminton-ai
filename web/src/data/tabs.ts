// The session cookie belongs to the whole browser. Keep notifications
// ephemeral and never broadcast a token, profile, match ID or media URL.
type Change = "session" | "matches"
const name = "badminton-update"

function channel(): BroadcastChannel | undefined {
  try {
    return new BroadcastChannel(name)
  } catch {
    return undefined
  }
}

export function changed(change: Change) {
  const bus = channel()
  if (bus) {
    bus.postMessage(change)
    bus.close()
  } else {
    try {
      localStorage.setItem(name, change)
      localStorage.removeItem(name)
    } catch {
      /* Optional, recheck with the server on return. */
    }
  }
}

export function watchTabs(update: (change: Change) => void) {
  const bus = channel()
  const check = (v: unknown) => {
    if (v === "session" || v === "matches") update(v)
  }
  const receive = (e: StorageEvent) => {
    if (e.key === name) check(e.newValue)
  }
  if (bus) bus.onmessage = (e) => check(e.data)
  else window.addEventListener("storage", receive)
  return () => {
    bus?.close()
    window.removeEventListener("storage", receive)
  }
}
