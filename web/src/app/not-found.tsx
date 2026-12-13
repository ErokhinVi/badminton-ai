import Link from "next/link"
import { Brand } from "@/ui/common"
import { t } from "@/data/ru"
export default function Missing() {
  return (
    <main className="center stack">
      <Brand />
      <h1>404</h1>
      <p>{t.lost}</p>
      <Link className="btn gold" href="/">
        {t.home}
      </Link>
    </main>
  )
}
