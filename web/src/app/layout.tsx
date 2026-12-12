import type { Metadata, Viewport } from "next";
import { Manrope, Prata } from "next/font/google";
import { StoreProvider } from "@/lib/store";
import "@/styles/site.css";

const prata = Prata({ weight: "400", subsets: ["latin", "cyrillic"], variable: "--font-prata", display: "swap" });
const manrope = Manrope({ weight: ["400", "500", "700"], subsets: ["latin", "cyrillic"], variable: "--font-manrope", display: "swap" });

export const metadata: Metadata = {
  title: "Badminton AI: разбор матчей по видео с телефона",
  description: "Загрузите запись игры с телефона и получите нарезку розыгрышей, статистику по корту и советы, у каждого из которых есть цифра и момент в видео.",
  icons: { icon: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/favicon.svg` },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0d2e22" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" className={`${prata.variable} ${manrope.variable}`}>
      <body>
        <a className="skip" href="#main">Перейти к содержанию</a>
        <StoreProvider>{children}</StoreProvider>
      </body>
    </html>
  );
}
