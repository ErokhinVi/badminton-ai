"use client"

import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type ReactNode } from "react"
import { ENTRY, timeAt, wideStop } from "./direction"
import { lightShuttle } from "./quill"
import { coverStill, type Composition, type Edition } from "./editions"
import { StripedPattern } from "@/components/ui/striped-pattern"
import { studioStill } from "./opening"
import { canFade, fade } from "./passage"
import { PointDialog } from "./point-dialog"
import { travel, type Travel } from "./travel"

// Keep the stripes parallel to the sweep on the tube. One scalable tile
// covers the whole viewport, avoiding joins and kinks across the image.
const sweep = Array.from({ length: 96 }, (_, row) =>
  `M0 ${row * 23}c650 -123 785 -932 1650 -1150`).join("")

type Props = {
  edition?: Edition
  composition?: Composition
  openingArt?: ReactNode
  brand: ReactNode
  account: ReactNode
  assets?: string
  film?: string
  primaryHref: string
  primaryLabel?: string
  exampleHref?: string
  exampleLabel?: string
  detailHref?: string
  initial?: number
  helpHref?: string
}

function ordinary(event: MouseEvent) {
  return event.button === 0 && !event.altKey && !event.metaKey && !event.shiftKey && !event.ctrlKey
}

// A failed request can predate hydration. Retain the native alt for
// assistive technology while fitting the visible caption inside the page.
function caption(image: HTMLImageElement | null) {
  if (!image) return
  const frame = image.parentElement!
  let still: HTMLCanvasElement | undefined
  const show = () => {
    frame.dataset.caption = image.alt
    // Reuse the projected shuttle for one still, even in data saver mode.
    if (frame.tagName !== "PICTURE" || still) return
    const index = matchMedia("(prefers-reduced-motion: reduce)").matches ? ENTRY : 0
    const canvas = document.createElement("canvas")
    const side = Math.min(3072, Math.ceil((image.clientWidth || innerWidth) * Math.max(1.5, devicePixelRatio)))
    canvas.width = canvas.height = side
    const edition = frame.closest<HTMLElement>(".pc-track")?.dataset.edition as Edition
    const ctx = canvas.getContext("2d", { alpha: edition !== "blue" })
    if (!ctx) return
    if (edition === "blue") lightShuttle(ctx, side, timeAt(index))
    else studioStill(ctx, side, edition)
    still = canvas
    still.className = "pc-art"
    still.setAttribute("aria-hidden", "true")
    frame.parentElement?.appendChild(still)
  }
  const hide = () => {
    delete frame.dataset.caption
    if (still) {
      still.remove()
      still.width = still.height = 1
      still = undefined
    }
  }
  if (image.complete && !image.naturalWidth) show()
  image.addEventListener("error", show)
  image.addEventListener("load", hide)
  return () => {
    image.removeEventListener("error", show)
    image.removeEventListener("load", hide)
    hide()
  }
}

/** One story shared by the public homepage and the private design review.
 * The application owns the account links. No account data enters this scene. */
export function Cover({
  edition = "blue", brand, account, assets = "/cover", film = assets, primaryHref, primaryLabel = "Разобрать матч",
  exampleHref = "#example", exampleLabel = "Открыть пример", detailHref = "#episode-2",
  initial, helpHref = "#help", composition = "light", openingArt,
}: Props) {
  const root = useRef<HTMLDivElement>(null)
  const clock = useRef<Travel | null>(null)
  const positions = useRef<HTMLHeadingElement>(null)
  const practice = useRef<HTMLHeadingElement>(null)
  const first = film + "/f1/" + coverStill(edition, false)
  const still = film + "/f1/" + coverStill(edition, true)
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const engine = travel(node, film, initial, edition, first)
    clock.current = engine
    return () => {
      clock.current = null
      engine.dispose()
    }
  }, [film, initial, edition, first])

  function advance(event: MouseEvent, to: number) {
    if (!ordinary(event) || !clock.current) return
    event.preventDefault()
    clock.current.go(to, to === 1 ? practice.current : positions.current)
  }

  function help(event: MouseEvent) {
    if (!ordinary(event) || helpHref !== "#help" || !canFade()) return
    const guide = document.getElementById("help")
    if (!guide) return
    event.preventDefault()
    const before = location.href
    fade(() => {
      if (!guide.isConnected || location.href !== before) return
      location.hash = helpHref
      guide.scrollIntoView({ block: "start", behavior: "instant" })
      guide.focus({ preventScroll: true })
    })
  }

  return (
    <div className="pc-track" data-edition={edition} data-composition={edition === "club" ? composition : undefined}
      id="top" ref={root} style={{ "--wide-stop": wideStop } as CSSProperties}>
      <noscript>
        <style>{`
          .pc-head .pc-account, .pc-actions > a, .pc-photo .pc-play, .pc-guide .pc-answers,
          .pc-studio-controls > :is(button,a), .landing footer button { display: none; }
          .pc-actions noscript { display: block; }
          .pc-actions noscript a { display: inline-flex; }
          .pc-actions noscript p { font-size: .95rem; max-width: 24em; margin-top: .9rem; }
        `}</style>
      </noscript>
      <header className="pc-head">
        <a className="pc-sign" tabIndex={0} href="#top" aria-label="Поток" onClick={event => {
          if (ordinary(event) && clock.current) {
            event.preventDefault()
            if (location.hash && location.hash !== "#top") {
              try { history.replaceState(history.state, "", "#top") } catch { /* Scrolling still works. */ }
            }
            clock.current.go(0)
          }
        }}>{brand}</a>
        <nav aria-label="Главное">
          <a className="pc-shoot" tabIndex={0} href={helpHref} onClick={help}>Как снимать</a>
          {account}
        </nav>
      </header>
      <div className="pc-pin">
        {edition === "club" && (
          <div className="pc-atmosphere" aria-hidden="true">
            {composition === "shadow"
              ? <div className="pc-sun" style={{ backgroundImage: "url(" + film + "/f1/net-light.webp)" }} />
              : (
                <StripedPattern className="pc-stripes" width={1650} height={1035}
                  viewBox="0 0 1650 1035" preserveAspectRatio="xMaxYMax slice">
                  <path d={sweep} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
                </StripedPattern>
              )}
          </div>
        )}
        <div aria-hidden="true" className="pc-surface" />

        <div className="pc-opening">
          <section className="pc-lead" aria-labelledby="cover-title">
            <div className="pc-copy">
              <h1 id="cover-title" tabIndex={-1}><span>Разбор матча</span><br /><span>по&nbsp;бадминтону</span></h1>
              <p>Поток найдет розыгрыши и&nbsp;покажет, где можно было сыграть иначе.</p>
              <div className="pc-actions">
                <a className="pc-primary" tabIndex={0} href={primaryHref}><span>{primaryLabel}</span></a>
                <a className="pc-example" tabIndex={0} href={exampleHref}>{exampleLabel}</a>
                <noscript>
                  <a className="pc-primary" tabIndex={0} href={assets + "/point.mp4"}><span>Смотреть розыгрыш</span></a>
                  <p>Включите JavaScript, чтобы открыть разбор.</p>
                </noscript>
              </div>
            </div>
            <div className="pc-object">
              {edition !== "blue" && <span className="pc-art pc-lens" aria-hidden="true" />}
              {openingArt ? <>
                <span className="pc-art pc-start" aria-hidden="true" />
                {openingArt}
              </> : (
                <picture className="pc-art">
                  <source media="(prefers-reduced-motion: reduce) and (max-width: 720px)" srcSet={still + "-phone.webp"} />
                  <source media="(prefers-reduced-motion: reduce), print" srcSet={still + ".webp"} />
                  <source media="(max-width: 720px)" srcSet={first + "-phone.webp"} />
                  <img ref={caption} className="pc-start" alt="" width="1760" height="1760" fetchPriority="high"
                    sizes="(max-aspect-ratio: 11/10) 112vw, min(67vw, 96svh)"
                    srcSet={first + "-phone.webp 960w, " + first + ".webp 1760w"}
                    src={first + ".webp"} />
                </picture>
              )}
            </div>
            <a className="pc-skip" href="#positions"
              onClick={event => advance(event, wideStop)}>
              К расстановке на корте
            </a>
          </section>
        </div>

        <section className="pc-analysis" id="positions" aria-labelledby="positions-title">
          <div className="pc-copy">
            <h2 id="positions-title" tabIndex={-1} ref={positions}>У&nbsp;сетки<br />никого</h2>
            <p>Оба игрока остались в&nbsp;глубине. Соперница сыграла коротко.</p>
          </div>
          <div className="pc-court">
            <img ref={caption} className="pc-still-court" src={film + (edition === "blue" ? "/f2/positions.webp" : "/f2/green.webp")} width="2120" height="1195" decoding="async" fetchPriority="low"
              alt="Оба игрока ближней пары стоят далеко от сетки. Соперница бьет в свободную зону." />
          </div>
          <a className="pc-skip" href="#point" onClick={event => advance(event, 1)}>
            К упражнению
          </a>
        </section>

        <section className="pc-training" id="point" aria-labelledby="point-title">
          <div className="pc-copy">
            <h2 id="point-title" tabIndex={-1} ref={practice}>Первый шаг<br />к&nbsp;сетке</h2>
            <p>Пусть напарник чередует короткие и&nbsp;длинные удары. Делайте разножку в&nbsp;момент его удара.</p>
            <div className="pc-actions">
              <a className="pc-primary" tabIndex={0} href={primaryHref}><span>{primaryLabel}</span></a>
              <a className="pc-detail" tabIndex={0} href={detailHref}>Совет к удару</a>
              <noscript>
                <a className="pc-primary" tabIndex={0} href={assets + "/point.mp4"}><span>Смотреть розыгрыш</span></a>
              </noscript>
            </div>
          </div>
          <div className="pc-photo">
            <img ref={caption} className="pc-still" src={assets + "/finish.webp"} alt="Игрок делает выпад к сетке"
              width="848" height="478" decoding="async" fetchPriority="low" />
            <PointDialog clip={assets + "/point.mp4"} poster={assets + "/finish.webp"} detailHref={detailHref} />
          </div>
        </section>
      </div>
    </div>
  )
}
