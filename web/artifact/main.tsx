// Стили первыми: порядок каскада как в Next (site.css, затем стили страниц).
import "@/styles/site.css";
import "@/styles/landing.css";
import "@/styles/app.css";
import { createRoot } from "react-dom/client";
import { StoreProvider } from "@/lib/store";
import { Shell } from "@/components/app/Shell";
import Home from "@/app/page";
import Login from "@/app/login/page";
import Privacy from "@/app/privacy/page";
import Matches from "@/app/app/page";
import MatchPage from "@/app/app/match/page";
import Progress from "@/app/app/progress/page";
import ProfilePage from "@/app/app/profile/page";
import NotFound from "@/app/not-found";
import { useRoute } from "./router";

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
  </>,
);
