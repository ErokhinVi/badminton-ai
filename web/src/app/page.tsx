"use client"
import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { preload } from "react-dom"
import { ArrowUpRight, ArrowDown, ArrowClockwise, Pause, Play, Plus } from "@phosphor-icons/react/ssr"
import { t } from "@/data/ru"
import { Brand } from "@/ui/common"
import { Info } from "@/ui/info"
import { StylePicker } from "@/ui/styles"
import { Example } from "@/ui/report"
import { api } from "@/data/api"
const phone = "(max-width: 600px)"
export default function Landing() {
  preload("/poster-800.webp", { as: "image", media: phone, fetchPriority: "high" })
  preload("/poster.webp", { as: "image", media: "not all and (max-width: 600px)", fetchPriority: "high" })
  const ref = useRef<HTMLVideoElement>(null)
  const [poster, showPoster] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [playing, toggle] = useState(false),
    [logged, enter] = useState(false)
  useEffect(() => {
    const v = ref.current!
    const auto = matchMedia("(min-width: 801px) and (prefers-reduced-motion: no-preference)").matches
    if (auto && !location.hash) v.play().catch(() => {})
    const obs = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) v.pause()
    })
    obs.observe(v)
    api<boolean>("/session")
      .then(enter)
      .catch(() => {})
    return () => obs.disconnect()
  }, [])
  function playFilm() {
    const v = ref.current!
    if (v.error) {
      setUnavailable(false)
      v.load()
    } else if (!v.paused) {
      v.pause()
      return
    }
    v.play().catch(() => toggle(false))
  }
  const next = logged ? "/app/" : "/login/#new"
  return (
    <main className="landing">
      <header className="limit row mast">
        <Brand />
        <nav className="row">
          <a href="#example">Пример разбора</a>
          <a href="#help">Вопросы</a>
        </nav>
        <StylePicker />
        <Link className="btn" href={logged ? "/app/" : "/login/"}>
          {logged ? "Матчи" : "Войти"}
          <ArrowUpRight />
        </Link>
      </header>
      <section className="intro limit">
        <div className="lead">
          <h1>
            Ваш матч <span>по розыгрышам</span>
          </h1>
          <p>
            Загрузите запись с телефона. Найдем корт и вырежем паузы. Нажмите на зону, чтобы увидеть, как вы
            там играли.
          </p>
          <div className="row wrap">
            <Link className="btn gold" href={next}>
              {logged ? "Мои матчи" : "Разобрать матч"}
              <ArrowUpRight size={21} />
            </Link>
            <a className="inline" href="#example">
              Смотреть пример
              <ArrowDown />
            </a>
          </div>
        </div>
        <div className="heroFilm">
          <video
            muted
            playsInline
            loop
            ref={ref}
            preload="none"
            src="/club.mp4"
            onClick={playFilm}
            onPlaying={(e) => {
              if (!e.currentTarget.error) showPoster(false)
            }}
            onError={() => {
              toggle(false)
              setUnavailable(true)
              showPoster(true)
            }}
            onPlay={(e) => toggle(!e.currentTarget.error)}
            onPause={() => toggle(false)}
          />
          {poster && (
            <picture>
              <source media={phone} srcSet="/poster-800.webp" />
              <img src="/poster.webp" alt="" fetchPriority="high" width={1600} height={900} />
            </picture>
          )}
          <button
            className="icon"
            aria-label={unavailable ? "Повторить загрузку видео" : playing ? "Пауза" : "Воспроизвести"}
            onClick={playFilm}
          >
            {unavailable ? <ArrowClockwise /> : playing ? <Pause /> : <Play />}
          </button>
        </div>
      </section>
      <section id="example" className="limit example">
        <div className="row spread">
          <h2>Пример разбора</h2>
          <small>EuroGames · Берн, 2023</small>
        </div>
        <Example />
      </section>
      <section id="help" className="limit help">
        <h2>Перед игрой</h2>
        <div>
          {t.faq.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <Plus />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
      <footer className="limit row spread wrap">
        <div className="row">
          <Brand />
          <small>{new Date().getFullYear()}</small>
        </div>
        <Info credits />
      </footer>
    </main>
  )
}
