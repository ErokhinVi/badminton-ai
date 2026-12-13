import type { Metadata, Viewport } from "next";
import { StoreProvider } from "@/lib/store";
import { ThemeSwitch } from "@/components/site/ThemeSwitch";
import { THEME_BOOT } from "@/lib/theme";
// Шрифты свои (Sofia Sans Extra Condensed и Golos Text из @fontsource-variable), подключены в tokens.css.
import "@/styles/site.css";

export const metadata: Metadata = {
  title: "Badminton AI: разбор любительских матчей по видео с телефона",
  description: "Загрузите запись матча по бадминтону с телефона. Мы разрежем ее на розыгрыши, покажем полет волана и места падения, посчитаем зоны и дадим советы с цифрами из вашей игры.",
  icons: { icon: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/favicon.svg` },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#051d14" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>
        <a className="skip" href="#main">Перейти к содержанию</a>
        <StoreProvider>{children}</StoreProvider>
        <ThemeSwitch />
      </body>
    </html>
  );
}
