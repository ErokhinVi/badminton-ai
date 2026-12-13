import Link from "next/link";
import { SmoothScroll } from "@/components/site/SmoothScroll";
import { Reveal } from "@/components/site/Reveal";
import { SiteNav } from "@/components/landing/SiteNav";
import { Hero } from "@/components/landing/Hero";
import { HowItWorks } from "@/components/landing/HowItWorks";
import { Inside } from "@/components/landing/Inside";
import { Examples } from "@/components/landing/Examples";
import { Faq } from "@/components/landing/Faq";
import { Footer } from "@/components/landing/Footer";
import "@/styles/landing.css";

export default function Home() {
  return (
    <>
      <SmoothScroll />
      <Reveal />
      <SiteNav />
      <main id="main">
        <Hero />
        <HowItWorks />
        <Inside />
        <Examples />
        <Faq />
        <section className="close" aria-labelledby="close-title">
          <div className="container close__row" data-reveal>
            <h2 id="close-title" className="close__title">Разберите свой следующий матч</h2>
            <div className="close__act">
              <Link href="/login/" prefetch={false} className="btn btn--primary">Разобрать свой матч</Link>
              <p className="close__note">Вход по коду из письма, без пароля</p>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
