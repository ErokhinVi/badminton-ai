"use client"

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { LogIn } from "lucide-react"
import { Cover } from "@/components/cover/cover"
import type { Composition, Edition } from "@/components/cover/editions"
import { carryAdvice } from "@/components/cover/advice-transfer"
import { Guide } from "@/components/cover/guide"
import { useSampleStart } from "@/components/cover/sample-start"
import { canFade, fade, restoring } from "@/components/cover/passage"
import { wideStop } from "@/components/cover/direction"
import { t } from "@/data/ru"
import { api } from "@/data/api"
import { watchTabs } from "@/data/tabs"
import { BrandMark, Credits } from "@/ui/common"
import { Info } from "@/ui/info"
import { Example } from "@/ui/example"

const demoLinks = ["#example", "#stats", "#analysis", "#advice", "#episode-2"]
type Origin = { pose: number; focus: ".pc-play" | ".pc-detail" | ".pc-example"; top?: number }
type View = { demo: boolean; initial?: number; origin?: Origin }

// A cold Back often restores the exact scroll position but drops the
// keyboard origin. The next Tab would otherwise rewind the whole cover.
const entrances = [".pc-lead .pc-primary", ".pc-training .pc-primary", ".pc-account", ".startMatch", ".loginLink"]
function rememberEntrance(link: HTMLAnchorElement, event: MouseEvent) {
  const index = entrances.findIndex(selector => link.matches(selector))
  if (index < 0) return
  // Firefox sends detail 1 for Enter. A mouse click can still match
  // :focus-visible immediately after a keyboard return.
  const native = event.nativeEvent
  const keyboard = link === document.activeElement &&
    ("pointerType" in native ? native.pointerType === "" : event.detail === 0)
  const potokEntrance = keyboard ? {
    index, hash: location.hash, y: scrollY, width: innerWidth, height: innerHeight,
  } : null
  if (!potokEntrance && !history.state?.potokEntrance) return
  try {
    history.replaceState({ ...history.state, potokEntrance }, "")
  } catch { /* Leave keyboard restoration to the browser. */ }
}

function returnedEntrance(main: HTMLElement | null) {
  const saved = history.state?.potokEntrance
  if (!main || !saved || !restoring() || !Number.isInteger(saved.index) || !entrances[saved.index] ||
      location.hash !== saved.hash || !Number.isFinite(saved.y) ||
      innerWidth !== saved.width || innerHeight !== saved.height || (window.visualViewport?.scale ?? 1) !== 1 ||
      document.activeElement !== document.body) return
  const link = main.querySelector<HTMLElement>(entrances[saved.index])
  if (!link) return
  const rect = link.getBoundingClientRect()
  // A fragment can shift by a line while the font loads. Keep focus
  // only if the previous scroll still falls within half a control.
  if (rect.height && rect.top >= -1 && rect.bottom <= innerHeight + 1 &&
      Math.abs(scrollY - saved.y) <= rect.height / 2) return link
}

// The report is mounted after the initial HTML. Firefox can resolve
// its fragment a second time just after pageshow and drop our focus.
function keepEntrance(main: HTMLElement | null, link: HTMLElement) {
  const guard = new AbortController()
  const cancel = () => guard.abort()
  const options = { passive: true, signal: guard.signal }
  for (const event of ["pointerdown", "touchstart", "keydown", "wheel", "pagehide", "hashchange"])
    window.addEventListener(event, cancel, options)
  window.addEventListener("pageshow", () => requestAnimationFrame(() => {
    if (!guard.signal.aborted && link === returnedEntrance(main)) link.focus({ preventScroll: true })
    cancel()
  }), options)
  return cancel
}

function previousOrigin(): Origin | undefined {
  const saved = history.state?.potokCover
  if (saved && Number.isFinite(saved.pose) && saved.pose >= 0 && saved.pose <= 1 &&
      [".pc-play", ".pc-detail", ".pc-example"].includes(saved.focus))
    return { pose: saved.pose, focus: saved.focus, top: Number.isFinite(saved.top) ? saved.top : undefined }
}

export function Landing({ edition, composition = "light", openingArt }: {
  edition: Edition
  composition?: Composition
  openingArt?: ReactNode
}) {
  const start = useSampleStart()
  const [logged, enter] = useState(false)
  const [view, setView] = useState<View>({ demo: false })
  const pending = useRef<Origin | null>(null)
  const main = useRef<HTMLElement>(null)
  const firstView = useRef(true)

  useEffect(() => {
    let version = 0
    function refresh() {
      const current = ++version
      api<boolean>("/session").then(active => {
        if (version === current) enter(active)
      }).catch(() => {})
    }
    const stop = watchTabs(change => { if (change === "session") refresh() })
    const restored = (event: PageTransitionEvent) => { if (event.persisted) refresh() }
    window.addEventListener("pageshow", restored)
    refresh()
    return () => {
      version++
      stop()
      window.removeEventListener("pageshow", restored)
    }
  }, [])

  // Keep the addressable report tabs and the selected rally mounted across
  // in-report hash changes. Unmounting releases the video and the frame cache.
  useLayoutEffect(() => {
    // A native link creates its history entry before hashchange is queued.
    // Back and Forward can both occur before the first paint.
    const entry = history.state
    function remember() {
      const source = pending.current
      if (!source || !demoLinks.includes(location.hash) || previousOrigin()) return
      try {
        history.replaceState({ ...(history.state ?? entry), potokCover: source }, "", location.href)
      } catch { /* The in-memory return point still works in a restricted webview. */ }
    }
    function visit(event?: HashChangeEvent) {
      if (event?.newURL && event.newURL !== location.href) return
      const hash = location.hash
      // Browser Back restores the viewport but can leave focus inside the FAQ.
      const restoredHeader = (hash === "#point" || hash === "#positions") && window.scrollY < 2
      if (event?.oldURL?.endsWith("#help") && (restoredHeader ||
          (!hash || hash === "#top") && document.activeElement?.closest("#help")))
        main.current?.querySelector<HTMLElement>(".pc-shoot")?.focus({ preventScroll: true })
      if (event && hash === "#help" && !document.activeElement?.closest("#help"))
        main.current?.querySelector<HTMLElement>("#help")?.focus({ preventScroll: true })
      const demo = demoLinks.includes(hash)
      const pose = hash === "#point" ? 1 : hash === "#positions" ? wideStop : hash === "#top" ? 0 : undefined
      // A visitor can scroll away from a native fragment while the initial
      // script is still in flight. Preserve that input on this first mount.
      if (!event && pose != null && (window.scrollY > 1 || document.querySelector(":target"))) {
        const track = main.current?.querySelector<HTMLElement>(".pc-track")
        const pin = track?.querySelector<HTMLElement>(".pc-pin")
        const offset = track?.hasAttribute("data-motion") && pin
          ? track.getBoundingClientRect().top + (track.offsetHeight - pin.offsetHeight) * pose
          : document.getElementById(hash.slice(1))?.getBoundingClientRect().top ?? 0
        if (Math.abs(offset) > 2) return
      }
      // On a cold Back, WebKit can resolve the fragment a second time
      // after restoring the old offset. Only repair an exact anchor.
      if (!event && pose != null && restoring()) {
        const saved = history.state?.potokScroll
        if (saved?.hash === hash && Number.isFinite(saved.y) && saved.y >= 0)
          window.scrollTo({ top: saved.y, behavior: "instant" })
        return
      }
      // Attach the return point to this history entry only. Forward after
      // Back must land on the same paused scene, including fractional stops.
      const source = pending.current
      // Back can arrive while a view transition is still capturing the cover.
      if (!demo) pending.current = null
      const origin = demo ? source ?? previousOrigin() : undefined
      if (demo && source) remember()
      const apply = () => setView(last => {
        if (demo) return last.demo ? last : { demo: true, origin }
        if (last.demo) return { demo: false, initial: last.origin?.pose ?? pose ?? 0, origin: last.origin }
        if (source) return { ...last, origin: source }
        return pose == null ? last : { demo: false, initial: pose }
      })
      // Never replay the entrance animation for an initial link or an
      // in-report tab change. A fast Back can overtake a pending capture.
      if (event && demo !== !!main.current?.querySelector(".mast") && canFade()) {
        const update = () => {
          if (main.current && hash === location.hash) flushSync(apply)
        }
        if (hash === "#episode-2" && source?.focus === ".pc-detail" && source.pose >= .975 && main.current)
          carryAdvice(main.current, update, fade)
        else fade(update)
      } else apply()
    }
    visit()
    window.addEventListener("popstate", remember)
    window.addEventListener("hashchange", visit)
    return () => {
      window.removeEventListener("popstate", remember)
      window.removeEventListener("hashchange", visit)
    }
  }, [])

  useLayoutEffect(() => {
    // A report URL mounts the cover first. Consume the return point only
    // on the first matching view, never on a later in-page tab change.
    const arrival = firstView.current && view.demo === demoLinks.includes(location.hash)
    const entrance = arrival ? returnedEntrance(main.current) : undefined
    if (arrival) firstView.current = false
    if (view.demo) {
      pending.current = null
      window.scrollTo({ top: 0, behavior: "instant" })
      const back = entrance ?? (arrival ? null : main.current?.querySelector<HTMLElement>(".pc-back"))
      back?.focus({ preventScroll: true })
      if (entrance && document.readyState !== "complete") return keepEntrance(main.current, entrance)
      return
    }
    if (!view.origin) {
      entrance?.focus({ preventScroll: true })
      return
    }
    const target = main.current?.querySelector<HTMLElement>(view.origin.focus)
    // A stacked cover has no camera pose. Restore the link within the viewport, even after reflow.
    if (target && view.origin.top != null && target.closest(".pc-track:not([data-motion])")) {
      const rect = target.getBoundingClientRect()
      const top = Math.max(8, Math.min(view.origin.top, innerHeight - rect.height - 8))
      window.scrollBy({ top: rect.top - top, behavior: "instant" })
    }
    target?.focus({ preventScroll: true })
  }, [view.demo, view.origin])

  function backToCover(event: MouseEvent<HTMLAnchorElement>) {
    if (view.origin?.top == null || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey || event.defaultPrevented) return

    // A stacked cover returns to a specific link within a section. A native
    // #top jump in WebKit can reset that offset after focus is restored.
    // Keep the address and normal Back/Forward without a second scroll.
    const oldURL = location.href
    try {
      // Keep the router snapshot. A fresh state queues a restore that can
      // overwrite the next native link after it has already taken focus.
      const state = { ...history.state }
      delete state.potokCover
      delete state.potokEntrance
      delete state.potokScroll
      history.pushState(state, "", event.currentTarget.hash)
    } catch { return }
    event.preventDefault()
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: location.href }))
  }

  function record(event: MouseEvent) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    const link = (event.target as Element).closest("a")
    if (!link) return
    rememberEntrance(link, event)
    if (view.demo || !demoLinks.includes(link.hash)) return
    const track = main.current?.querySelector<HTMLElement>(".pc-track")
    const point = link.hash === "#episode-2" && !link.matches(".pc-example")
    const pose = track?.dataset.pose
    const focus = point ? (link.closest(".pc-point") ? ".pc-play" : ".pc-detail") : ".pc-example"
    pending.current = {
      pose: pose !== undefined ? Number(pose) / 1000 : point ? 1 : 0,
      focus,
      top: track?.hasAttribute("data-motion") ? undefined : track?.querySelector(focus)?.getBoundingClientRect().top,
    }
  }

  const next = logged ? "/app/" : "/login/#new"
  const footer = (
    <footer className="limit row spread wrap">
      {view.demo && <a className="brand" href="#top" aria-label="Поток, к обложке"><BrandMark /></a>}
      <Info credits />
      <noscript><Credits /></noscript>
    </footer>
  )
  return (
    <main className="landing" data-edition={edition} ref={main} onClickCapture={record}>
      {view.demo ? (
        <>
          <header className="mast">
            <div className="limit row">
              <a className="pc-back brand" aria-label="Поток, на главную" onClick={backToCover}
                href={(view.origin?.pose ?? 0) > .72 ? "#point" : "#top"}>
                <BrandMark />
              </a>
              {!logged && (
                <a className="loginLink" href="/login/" aria-label="Войти">
                  <LogIn size={19} aria-hidden /><span>Войти</span>
                </a>
              )}
              <a className="btn startMatch" href={next}>{logged ? "Мои матчи" : "Разобрать матч"}</a>
            </div>
          </header>
          <section id="example" className="limit example" aria-labelledby="sample-title">
            <h1 className="sr-only" id="sample-title">Пример разбора матча</h1>
            <Example start={start} />
          </section>
          {footer}
        </>
      ) : (
        <>
          <Cover
            edition={edition}
            composition={composition}
            openingArt={openingArt}
            exampleHref={openingArt ? "#episode-2" : undefined}
            film={process.env.NEXT_PUBLIC_COVER_FILM}
            brand={<BrandMark />}
            account={<a className="pc-account" href={logged ? "/app/" : "/login/"}>{logged ? "Мои матчи" : "Войти"}</a>}
            primaryHref={next}
            initial={view.initial}
          />
          <div className="pc-tail">
            <Guide items={t.faq} film={process.env.NEXT_PUBLIC_COVER_FILM} blue={edition === "blue"} />
            {footer}
          </div>
        </>
      )}
    </main>
  )
}
