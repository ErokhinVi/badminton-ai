import { preload } from "react-dom"
import { t } from "@/data/ru"
import "@fontsource-variable/onest/index.css"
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
import "@/components/cover/cover.css"
import "@/components/cover/point-dialog.css"
import "@/components/cover/guide.css"
export const metadata = {
  applicationName: t.brand,
  title: t.brand,
  description: "Разбор матча по бадминтону. Видео, розыгрыши и позиции на корте.",
}
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#173dbe" }
export default function Layout({ children }: { children: React.ReactNode }) {
  // Use the same hashed asset as the stylesheet so the first Russian heading can use Onest.
  const font = new URL("@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2", import.meta.url)
  preload(font.pathname, { as: "font", type: "font/woff2", crossOrigin: "anonymous" })
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  )
}
