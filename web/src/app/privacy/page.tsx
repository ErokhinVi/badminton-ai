import type { Metadata } from "next";
import { SiteNav } from "@/components/landing/SiteNav";
import { Footer } from "@/components/landing/Footer";
import "@/styles/landing.css";

export const metadata: Metadata = { title: "Конфиденциальность: Badminton AI" };

export default function Privacy() {
  return (
    <>
      <SiteNav anchors={false} />
      <main id="main" className="container prose">
        <h1>Конфиденциальность</h1>
        <p className="lead">Коротко: ваши видео и разборы видите только вы.</p>
        <h2>Что мы храним</h2>
        <p>Почту, на которую приходит код для входа. Видео, которые вы загрузили, кадр для разметки и готовый разбор. Все это лежит на нашем сервере.</p>
        <h2>Кто видит видео</h2>
        <p>Только владелец аккаунта. Открыты всем лишь два матча из примеров на главной: игроки на них согласились.</p>
        <h2>Удаление</h2>
        <p>Матч можно удалить в приложении. Вместе с ним удаляются видео, кадры и разбор.</p>
      </main>
      <Footer />
    </>
  );
}
