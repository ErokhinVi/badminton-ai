import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";

export function SiteNav() {
  return (
    <header className="site-nav">
      <div className="container site-nav__row">
        <Wordmark />
        <Link href="/login/" className="btn btn--quiet btn--sm">Войти</Link>
      </div>
    </header>
  );
}
