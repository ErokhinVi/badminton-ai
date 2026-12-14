import { t } from "@/data/ru"
import "@fontsource-variable/onest/index.css"
import "./globals.css"
import "./landing.css"
import "./product.css"
import "./report.css"
import "./playback.css"
import "./traces.css"
import "./analytics.css"
export const metadata = {
  applicationName: t.brand,
  title: t.brand,
  description: "Разбор матча по бадминтону. Видео, розыгрыши и позиции на корте.",
}
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" }
// Run the logo entrance only for a fresh visit to the home page.
const welcomeScript = `(()=>{
  if(location.pathname==="/" && !location.hash && !matchMedia("(prefers-reduced-motion: reduce)").matches){
    let seen = false;
    try{seen=sessionStorage.getItem("potok-welcome")==="seen"}catch{}
    if(!seen)document.documentElement.setAttribute("data-entry","");
  }
})()`
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: welcomeScript }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
