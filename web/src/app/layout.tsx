import { t } from "@/data/ru"
import "@fontsource-variable/golos-text/index.css"
import "@fontsource-variable/onest/index.css"
import "@fontsource-variable/ibm-plex-sans/index.css"
import "./globals.css"
import "./landing.css"
import "./product.css"
import "./playback.css"
export const metadata = {
  title: t.brand,
  description: "Разбор матча по бадминтону. Видео, розыгрыши и позиции на корте.",
}
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" }
// Apply a linked style before first paint, even if the browser blocks storage.
const themeScript = `(()=>{
  const names = ["club", "paper", "line"];
  let name = new URLSearchParams(location.search).get("design");
  try {
    if (names.includes(name)) localStorage.setItem("court-style", name);
    else name = localStorage.getItem("court-style");
  } catch {}
  document.documentElement.dataset.design = names.includes(name) ? name : "club";
})()`
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
