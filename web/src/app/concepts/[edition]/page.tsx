import { Landing } from "@/ui/landing"
import { editions, type Edition } from "@/components/cover/editions"

type Props = { params: Promise<{ edition: Exclude<Edition, "club"> }> }

export const dynamicParams = false
export function generateStaticParams() {
  return Object.keys(editions).filter(name => name !== "club").map(edition => ({ edition }))
}

export async function generateMetadata({ params }: Props) {
  const { edition } = await params
  return { title: "Поток / " + editions[edition].title, robots: { index: false } }
}
export async function generateViewport({ params }: Props) {
  const { edition } = await params
  return { themeColor: editions[edition].background }
}

export default async function Concept({ params }: Props) {
  return <Landing edition={(await params).edition} />
}
