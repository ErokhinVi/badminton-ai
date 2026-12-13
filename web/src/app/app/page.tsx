"use client";

import Link from "next/link";
import { CardSkeletons, MatchCard } from "@/components/app/MatchCard";
import { isBusy } from "@/components/app/Processing";
import { ShootingGuide } from "@/components/app/ShootingGuide";
import { useShell } from "@/components/app/Shell";
import { source } from "@/lib/backend";
import { fmt } from "@/lib/format";
import { useAsync, usePoll } from "@/lib/hooks";
import { messageOf } from "@/lib/source";
import { useSession } from "@/lib/store";
import type { MatchSummary } from "@/lib/types";

const ORDER: Record<MatchSummary["status"], number> = { processing: 0, queued: 1, uploading: 2, needs_setup: 3, failed: 4, ready: 5 };
const sortOwn = (a: MatchSummary, b: MatchSummary) => ORDER[a.status] - ORDER[b.status] || b.date.localeCompare(a.date);

export default function Matches() {
  const session = useSession();
  const { openUpload, version } = useShell();
  const userKey = session.user?.id ?? "";
  const list = useAsync(() => source().listMatches(), [version, userKey], messageOf);
  const all = list.data ?? [];
  const own = all.filter((m) => !m.example).sort(sortOwn);
  const examples = all.filter((m) => m.example).sort((a, b) => b.date.localeCompare(a.date));
  usePoll(list.reload, 3000, own.some((m) => isBusy(m.status)));

  const isApi = session.mode === "api";
  const signedIn = isApi && !!session.user;
  const guest = isApi && session.status === "ready" && !session.user;
  const firstLoad = list.loading && !list.data;
  const readyOwn = own.filter((m) => m.status === "ready");

  return (
    <div className="container page">
      <div className="page__head">
        <div>
          <h1 className="page__title">Матчи</h1>
          {signedIn && own.length > 0 && (
            <p className="ink-2 num">
              {ownSummary(own)}
            </p>
          )}
        </div>
      </div>

      {list.error && !list.data && (
        <div className="notice" role="alert">
          <p>{list.error}</p>
          <button type="button" className="btn btn--quiet btn--sm" onClick={list.reload}>Повторить</button>
        </div>
      )}

      {signedIn && (
        <section className="msection" aria-labelledby="own-title">
          <h2 id="own-title" className="sr-only">Мои матчи</h2>
          {firstLoad ? (
            <CardSkeletons />
          ) : own.length ? (
            <ul className="mgrid">
              {own.map((m) => <MatchCard key={m.id} m={m} canEdit onSetup={() => openUpload({ setupId: m.id })} />)}
            </ul>
          ) : (
            !list.error && (
              <div className="first">
                <div className="first__text">
                  <h2 className="first__title">Загрузите первый матч</h2>
                  <p className="ink-2">Снимите игру на телефон и загрузите файл. Мы разрежем матч на розыгрыши и посчитаем, где вы теряете очки.</p>
                  <button type="button" className="btn btn--primary" onClick={() => openUpload()}>Загрузить матч</button>
                </div>
                <ShootingGuide />
              </div>
            )
          )}
        </section>
      )}

      {guest && (
        <div className="notice">
          <p>Войдите, чтобы загрузить свой матч. Примеры ниже открыты всем.</p>
          <Link href="/login/?next=%2Fapp%2F" className="btn btn--primary btn--sm">Войти</Link>
        </div>
      )}

      {(examples.length > 0 || (firstLoad && !signedIn)) && (
        <section className="msection" aria-labelledby="ex-title">
          <div className="msection__head">
            <h2 id="ex-title" className="msection__title">Примеры</h2>
            <p className="muted">Матчи нашей команды, показываем с согласия игроков</p>
          </div>
          {firstLoad ? (
            <CardSkeletons n={2} />
          ) : (
            <ul className="mgrid">
              {examples.map((m) => <MatchCard key={m.id} m={m} canEdit={false} onSetup={() => {}} />)}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function ownSummary(own: MatchSummary[]) {
  const n = (f: (m: MatchSummary) => boolean) => own.filter(f).length;
  const ready = n((m) => m.status === "ready");
  const busy = n((m) => m.status === "uploading" || m.status === "queued" || m.status === "processing");
  const setup = n((m) => m.status === "needs_setup");
  const failed = n((m) => m.status === "failed");
  return [
    ready && fmt.count(ready, "разбор готов", "разбора готовы", "разборов готово"),
    busy && `${busy} в работе`,
    setup && `${fmt.count(setup, "ждет", "ждут", "ждут")} разметки`,
    failed && `${failed} с ошибкой`,
  ]
    .filter(Boolean)
    .join(", ");
}
