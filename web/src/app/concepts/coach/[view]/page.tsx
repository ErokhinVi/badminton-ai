import { editions } from "@/components/cover/editions"
import { Landing } from "@/ui/landing"
import { Study } from "../study"
import "../study.css"

const names = { step: "Подсказка на видео", strike: "В момент удара", court: "Проекция на корт", twin: "На шаг раньше" }
type Props = { params: Promise<{ view: keyof typeof names }> }

export const dynamicParams = false
export const viewport = { themeColor: editions.club.background }
export const generateStaticParams = () => Object.keys(names).map(view => ({ view }))

export async function generateMetadata({ params }: Props) {
  return { title: "Поток / " + names[(await params).view], robots: { index: false } }
}

export default async function Review({ params }: Props) {
  return <Landing edition="club" openingArt={<Study view={(await params).view} />} />
}
