import { Suspense } from "react"
import { Match } from "@/ui/screens"
export function generateStaticParams() {
  return [{ id: "local" }]
}
export default function Page() {
  return (
    <Suspense fallback={<p>Открываем запись…</p>}>
      <Match />
    </Suspense>
  )
}
