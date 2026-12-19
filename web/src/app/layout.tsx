import { preload } from "react-dom"
import { t } from "@/data/ru"
import "@fontsource-variable/onest/index.css"
import "@fontsource-variable/cormorant-garamond/wght-italic.css"
import "./globals.css"
import "./landing.css"
import "./product.css"
import "./report.css"
import "./playback.css"
import "./traces.css"
import "./analytics.css"
import "@/components/net/net.css"
import "./positions.css"
import "./episode-entry.css"
import "./review.css"
import "@/components/cover/cover.css"
import "@/components/cover/point-dialog.css"
import "@/components/cover/guide.css"
import "@/components/cover/editions.css"
import "@/components/cover/composition.css"
export const metadata = {
  applicationName: t.brand,
  title: t.brand,
  description: "Разбор матча по бадминтону. Видео, розыгрыши и позиции на корте.",
}
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#eef0e6" }
export default function Layout({ children }: { children: React.ReactNode }) {
  // Cyrillic letters and the spaces between them come from different files.
  // A late change in line width can make WebKit resolve a fragment twice.
  const cyrillic = new URL("@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2", import.meta.url)
  const latin = new URL("@fontsource-variable/onest/files/onest-latin-wght-normal.woff2", import.meta.url)
  for (const font of [cyrillic, latin])
    preload(font.pathname, { as: "font", type: "font/woff2", crossOrigin: "anonymous" })
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  )
}
