import { Landing } from "@/ui/landing"
import { editions } from "@/components/cover/editions"

export const metadata = { title: "Поток / Тень сетки", robots: { index: false } }
export const viewport = { themeColor: editions.club.background }

export default function Shadow() {
  return <Landing edition="club" composition="shadow" />
}
