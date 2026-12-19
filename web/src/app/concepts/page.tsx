import { BrandMark } from "@/ui/common"
import { UnderlineLink } from "@/components/ui/underline-link"
import { editions, studios } from "@/components/cover/editions"
import { CoverSample } from "./sample"
import "./concepts.css"

export const metadata = { title: "Обложки Потока", robots: { index: false } }
export const viewport = { themeColor: "#f8f9f4" }

export default function Concepts() {
  const film = process.env.NEXT_PUBLIC_COVER_FILM || "/cover"
  return (
    <main className="pc-lookbook">
      <header>
        <a className="brand" href="/" tabIndex={0} aria-label="Поток, на главную"><BrandMark /></a>
        <h1 className="sr-only">Обложки Потока</h1>
        <nav aria-label="Еще варианты">
          <UnderlineLink href="/brand/potok.svg" tabIndex={0} download="potok.svg">Скачать SVG</UnderlineLink>
          <UnderlineLink href="/concepts/shadow/" tabIndex={0}>Тень сетки</UnderlineLink>
          <UnderlineLink href={editions.blue.href} tabIndex={0}>Синяя версия</UnderlineLink>
        </nav>
      </header>
      <nav className="pc-samples" aria-label="Варианты главной страницы">
        {studios.map(edition => <CoverSample key={edition} edition={edition} film={film} />)}
      </nav>
    </main>
  )
}
