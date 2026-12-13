import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";
import { SectionLink } from "./SectionLink";

export function SiteNav({ anchors = true }: { anchors?: boolean }) {
  return (
    <header className="site-nav">
      <div className="container site-nav__row">
        <Wordmark />
        <nav className="site-nav__end" aria-label="Главное">
          {anchors && <SectionLink to="examples" className="site-nav__link">Примеры</SectionLink>}
          <Link href="/login/" prefetch={false} className="btn btn--quiet btn--sm">Войти</Link>
        </nav>
      </div>
    </header>
  );
}
