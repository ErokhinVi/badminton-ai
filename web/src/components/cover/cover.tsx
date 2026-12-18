"use client"

import { ArrowDown, ArrowUpRight } from "lucide-react"
import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type ReactNode } from "react"
import { ENTRY, wideStop } from "./direction"
import { FlightSketch } from "./quill"
import { canFade, fade } from "./passage"
import { PointDialog } from "./point-dialog"
import { travel, type Travel } from "./travel"

type Props = {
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
    still = new FlightSketch().sample(index, Infinity, true, window.innerWidth <= 720)?.image
    if (!still) return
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
  brand, account, assets = "/cover", film = assets, primaryHref, primaryLabel = "Разобрать матч",
  exampleHref = "#example", exampleLabel = "Открыть пример", detailHref = "#episode-2",
  initial, helpHref = "#help",
}: Props) {
  const root = useRef<HTMLDivElement>(null)
  const clock = useRef<Travel | null>(null)
  const positions = useRef<HTMLHeadingElement>(null)
  const practice = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const engine = travel(node, film, initial)
    clock.current = engine
    return () => {
      clock.current = null
      engine.dispose()
    }
  }, [film, initial])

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
    <div className="pc-track" id="top" ref={root} style={{ "--wide-stop": wideStop } as CSSProperties}>
      <noscript>
        <style>{`
          .pc-head .pc-account, .pc-actions > a, .pc-photo .pc-play, .pc-guide .pc-answers,
          .pc-studio-controls > :is(button,a), .landing footer button { display: none; }
          .pc-actions noscript { display: block; }
          .pc-actions noscript a { display: inline-flex; }
          .pc-actions noscript p { font-size: .95rem; max-width: 24em; margin-top: .9rem; }
        `}</style>
      </noscript>
      <div className="pc-pin">
        <canvas aria-hidden="true" className="pc-canvas" width="1" height="1" />
        <header className="pc-head">
          <a className="pc-sign" href="#top" aria-label="Поток" onClick={event => {
            if (ordinary(event) && clock.current) {
              event.preventDefault()
              clock.current.go(0)
            }
          }}>{brand}</a>
          <nav aria-label="Главное">
            <a className="pc-shoot" href={helpHref} onClick={help}>Как снимать</a>
            {account}
          </nav>
        </header>

        <div className="pc-opening">
          <section className="pc-lead" aria-labelledby="cover-title">
            <div className="pc-copy">
              <h1 id="cover-title" tabIndex={-1}>Разбор матча<br />по&nbsp;бадминтону</h1>
              <p>Поток делит видео на&nbsp;розыгрыши и&nbsp;подсказывает, что отработать.</p>
              <div className="pc-actions">
                <a className="pc-primary" href={primaryHref}><span>{primaryLabel}</span></a>
                <a className="pc-example" href={exampleHref}>{exampleLabel}<ArrowUpRight aria-hidden size={19} /></a>
                <noscript>
                  <a className="pc-primary" href={assets + "/point.mp4"}><span>Смотреть розыгрыш</span></a>
                  <p>Для интерактивного разбора включите JavaScript.</p>
                </noscript>
              </div>
            </div>
            <div className="pc-object">
              <picture className="pc-art">
                <source media="(prefers-reduced-motion: reduce) and (max-width: 720px)" srcSet={film + "/f1/still-phone.webp"} />
                <source media="(prefers-reduced-motion: reduce), print" srcSet={film + "/f1/still.webp"} />
                <source media="(max-width: 720px)" srcSet={film + "/f1/start-phone.webp"} />
                <img ref={caption} className="pc-start" alt="" width="1760" height="1760" fetchPriority="high"
                  sizes="(max-aspect-ratio: 11/10) 112vw, min(67vw, 96svh)"
                  srcSet={film + "/f1/start-phone.webp 960w, " + film + "/f1/start.webp 1760w"}
                  src={film + "/f1/start.webp"} />
              </picture>
            </div>
            <a className="pc-next" href="#positions" aria-label="Как это работает"
              onClick={event => advance(event, wideStop)}>
              <ArrowDown aria-hidden strokeWidth={1.35} size={23} /><span>Как это работает</span>
            </a>
          </section>
        </div>

        <section className="pc-analysis" id="positions" aria-labelledby="positions-title">
          <div className="pc-copy">
            <h2 id="positions-title" tabIndex={-1} ref={positions}>У&nbsp;сетки<br />никого</h2>
            <p>Ближняя пара осталась в&nbsp;глубине. Соперница сыграла коротко.</p>
          </div>
          <div className="pc-court">
            <img ref={caption} className="pc-still-court" src={film + "/f2/positions.webp"} width="1272" height="717" decoding="async" fetchPriority="low"
              alt="Позиции четырёх игроков в момент удара. Перед ближней парой свободна вся зона у сетки." />
          </div>
          <a className="pc-next" href="#point" aria-label="Что отработать" onClick={event => advance(event, 1)}>
            <ArrowDown aria-hidden strokeWidth={1.35} size={23} /><span>Что отработать</span>
          </a>
        </section>

        <section className="pc-training" id="point" aria-labelledby="point-title">
          <div className="pc-copy">
            <h2 id="point-title" tabIndex={-1} ref={practice}>Первый шаг<br />к&nbsp;сетке</h2>
            <p>Пусть напарник чередует короткие и&nbsp;длинные удары. Когда&nbsp;он&nbsp;бьёт, делайте разножку.</p>
            <div className="pc-actions">
              <a className="pc-primary" href={primaryHref}><span>{primaryLabel}</span></a>
              <a className="pc-detail" href={detailHref}>Совет к удару<ArrowUpRight aria-hidden size={19} /></a>
              <noscript>
                <a className="pc-primary" href={assets + "/point.mp4"}><span>Смотреть розыгрыш</span></a>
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
