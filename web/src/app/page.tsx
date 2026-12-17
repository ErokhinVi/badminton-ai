"use client"
import { useEffect, useState, type ReactNode } from "react"
import { NetStage } from "@/components/net/stage"
import { useNetDemo } from "@/ui/use-net-demo"
import Link from "next/link"
import { Library, Plus, Upload, LogIn } from "lucide-react"
import { WelcomeMark } from "@/components/ui/welcome-mark"
import { t } from "@/data/ru"
import { Brand } from "@/ui/common"
import { Info } from "@/ui/info"
import { Example } from "@/ui/report"
import { api } from "@/data/api"
function LandingNet({ children }: { children: ReactNode }) {
  const demo = useNetDemo()
  return <NetStage demo={demo} header={children} />
}

export default function Landing() {
  const [logged, enter] = useState(false)
  useEffect(() => {
    api<boolean>("/session")
      .then(enter)
      .catch(() => {})
  }, [])
  const next = logged ? "/app/" : "/login/#new"
  return (
    <main className="landing">
      <LandingNet>
        <header className="mast">
          <div className="limit row">
            <WelcomeMark />
            <a className="watchLink" href="#example">
              К видео
            </a>
            <a className="shootLink" href="#help">
              Как снимать
            </a>
            {!logged && (
              <Link prefetch={false} className="btn loginLink" href="/login/" aria-label="Войти">
                <LogIn size={19} />
                <span>Войти</span>
              </Link>
            )}
            <Link
              prefetch={false}
              className="btn gold startMatch"
              href={next}
              aria-label={logged ? "Мои матчи" : "Разобрать матч"}
            >
              {logged ? <Library size={20} /> : <Upload size={19} strokeWidth={2.4} />}
              {logged ? (
                "Мои матчи"
              ) : (
                <span>
                  Разобрать<span className="matchWord"> матч</span>
                </span>
              )}
            </Link>
          </div>
        </header>
      </LandingNet>
      <section id="example" className="limit example">
        <Example />
      </section>
      <section id="help" className="limit help">
        <h2>Вопросы</h2>
        <div>
          {t.faq.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <Plus size="1em" />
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
