import { Fragment } from "react";
import Link from "next/link";
import { SmoothScroll } from "@/components/site/SmoothScroll";
import { SiteNav } from "@/components/landing/SiteNav";
import { HeroCourt } from "@/components/landing/HeroCourt";
import { HowItWorks } from "@/components/landing/HowItWorks";
import { Inside } from "@/components/landing/Inside";
import { Statement } from "@/components/landing/Statement";
import { Faq } from "@/components/landing/Faq";
import { Footer } from "@/components/landing/Footer";
import { Court } from "@/components/court/Court";
import "@/styles/landing.css";

function Words({ text, offset = 0 }: { text: string; offset?: number }) {
  return text.split(" ").map((w, i) => (
    <Fragment key={i}><span className="mask"><span className="mask__in" style={{ ["--d" as string]: `${(offset + i) * 70}ms` }}>{w}</span></span>{" "}</Fragment>
  ));
}

export default function Home() {
  return (
    <>
      <SmoothScroll />
      <SiteNav />
      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="container hero__grid">
            <div className="hero__copy">
              <h1 id="hero-title" className="hero__title">
                <span className="hero__name"><Words text="Badminton AI." /></span>
                <Words text="Разбор ваших матчей по видео с телефона" offset={2} />
              </h1>
              <p className="lead ink-2 hero__lead">Поставьте телефон за задней линией и сыграйте как обычно. Мы разрежем матч на розыгрыши, посчитаем, где вы стоите и где теряете очки, и подскажем, что потренировать.</p>
              <div className="hero__actions">
                <Link href="/login/" className="btn btn--primary">Разобрать свой матч</Link>
                <p className="muted hero__note">Одиночка и пары</p>
              </div>
            </div>
            <HeroCourt />
          </div>
        </section>
        <HowItWorks />
        <Inside />
        <Statement />
        <Faq />
        <section className="close" aria-labelledby="close-title">
          <div className="container close__row">
            <div className="close__copy">
              <h2 id="close-title">Разберите свой следующий матч</h2>
              <Link href="/login/" className="btn btn--primary">Разобрать свой матч</Link>
            </div>
            <div className="close__court" aria-hidden="true"><Court label="" /></div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
