import { Landing } from "@/ui/landing"
import { editions } from "@/components/cover/editions"

export const viewport = { themeColor: editions.club.background }

export default function Home() {
  return <Landing edition="club" />
}
