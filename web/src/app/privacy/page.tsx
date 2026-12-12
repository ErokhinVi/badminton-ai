import type { Metadata } from "next";
import { SiteNav } from "@/components/landing/SiteNav";
import { Footer } from "@/components/landing/Footer";
import "@/styles/landing.css";

export const metadata: Metadata = { title: "Конфиденциальность: Badminton AI" };

export default function Privacy() {
  return (
    <>
      <SiteNav />
      <main id="main" className="container prose">
        <h1>Конфиденциальность</h1>
        <p className="lead ink-2">Это прототип. Он ничего не отправляет на сервер: файлы, профиль и матчи хранятся только в вашем браузере.</p>
        <h2>Ваши видео</h2>
        <p>В рабочей версии видео увидите только вы. Для обучения модели мы возьмем запись лишь с вашего отдельного согласия, его можно дать или отозвать в профиле.</p>
        <h2>Удаление</h2>
        <p>Матч можно удалить вместе с видео и разбором. Чтобы стереть данные прототипа, нажмите «Сбросить демо» в профиле.</p>
      </main>
      <Footer />
    </>
  );
}
