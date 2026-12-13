// Стили первыми: порядок каскада как в Next (site.css, затем стили страниц).
import "@/styles/site.css";
import "@/styles/landing.css";
import "@/styles/app.css";
import { createRoot } from "react-dom/client";
import { setSource } from "@/lib/backend";
import { createDemoSource } from "@/lib/demo";
import { StoreProvider } from "@/lib/store";
import { ThemeSwitch } from "@/components/site/ThemeSwitch";
import type { MatchReport, MatchSummary } from "@/lib/types";
import { Shell } from "@/components/app/Shell";
import Home from "@/app/page";
import Login from "@/app/login/page";
import Privacy from "@/app/privacy/page";
import Matches from "@/app/app/page";
import MatchPage from "@/app/app/match/page";
import Progress from "@/app/app/progress/page";
import ProfilePage from "@/app/app/profile/page";
import NotFound from "@/app/not-found";
import index from "../public/demo/index.json";
import m1 from "../public/demo/m1.json";
import m2 from "../public/demo/m2.json";
import { useRoute } from "./router";

// Артефакт живет без сервера: только примеры, отчеты встроены в страницу. Видео лежит отдельно
// в папке demo/ рядом со страницей; если оно недоступно, плеер честно пишет, что видео не загрузилось.
setSource(
  createDemoSource({
    basePath: ".", // видео и кадры лежат рядом со страницей: ./demo/m2.mp4
    data: { index: index as MatchSummary[], reports: { m1: m1 as unknown as MatchReport, m2: m2 as unknown as MatchReport } },
  }),
);

const APP: Record<string, () => React.ReactElement> = {
  "/app/": Matches,
  "/app/match/": MatchPage,
  "/app/progress/": Progress,
  "/app/profile/": ProfilePage,
};

function Screen() {
  const { path } = useRoute();
  if (path === "/") return <Home />;
  if (path === "/login/") return <Login />;
  if (path === "/privacy/") return <Privacy />;
  const Page = APP[path];
  if (Page) return <Shell><Page /></Shell>;
  return <NotFound />;
}

createRoot(document.getElementById("root")!).render(
  <>
    <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); document.getElementById("main")?.scrollIntoView(); }}>Перейти к содержанию</a>
    <StoreProvider>
      <Screen />
    </StoreProvider>
    <ThemeSwitch />
  </>,
);
