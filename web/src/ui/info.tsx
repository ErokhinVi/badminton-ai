"use client"
import { useState } from "react"
import { Modal, Credits } from "./common"
import { t } from "@/data/ru"

const contact = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim()
const address = contact && /^[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(contact) ? contact : null
const documents = [process.env.NEXT_PUBLIC_PRIVACY_URL, process.env.NEXT_PUBLIC_TERMS_URL]
function Privacy() {
  return (
    <>
      <p>
        Почта нужна для входа. На сервере хранятся профиль, записи матчей и разборы. На чужом устройстве
        нажмите «Выйти» в профиле после просмотра.
      </p>
      <p>
        Если загрузка оборвалась, принятые части файла доступны для продолжения в течение суток. После
        обработки на сервере остается видео для просмотра.
      </p>
      <p>
        Модели обрабатывают видео на сервере приложения. Сейчас записи не используются для обучения. Выбор в
        профиле сохраняется отдельно.
      </p>
      <p>
        Матч можно удалить вместе с видео и разбором. Удаление аккаунта в профиле закроет доступ ко всем
        записям и ссылкам на клипы.
      </p>
    </>
  )
}
function Usage() {
  return (
    <>
      <p>Загружайте записи с согласия участников. Если на видео есть звук, он попадет и в клип.</p>
      <p>
        Клип могут посмотреть и скачать все, у кого есть ссылка. В отчете можно отозвать ссылку. Скачанные
        копии останутся у получателей.
      </p>
      <p>
        Границы розыгрышей, позиции игроков и удары могут быть неточными. Проверяйте их по видео. Счет
        появится, когда вы отметите исходы розыгрышей.
      </p>
    </>
  )
}
export function Info({ credits = false }: { credits?: boolean }) {
  const [selected, open] = useState<number | null>(null)
  return (
    <>
      <div className="infoLinks">
        {t.legal.slice(0, credits ? 3 : 2).map((text, i) => (
          <button type="button" key={text} onClick={() => open(i)}>
            {text}
          </button>
        ))}
        {address && credits && <a href={"mailto:" + address}>{address}</a>}
      </div>
      {selected !== null && (
        <Modal close={() => open(null)}>
          <h2 id="modal-heading">{t.legal[selected]}</h2>
          {selected === 0 ? <Privacy /> : selected === 1 ? <Usage /> : <Credits />}
          {documents[selected]?.startsWith("https://") && (
            <a className="inline txt" href={documents[selected]} target="_blank" rel="noopener noreferrer">
              {selected === 0 ? "Политика конфиденциальности" : "Условия использования"}
            </a>
          )}
          {address && selected < 2 && (
            <a className="inline txt" href={"mailto:" + address}>
              {address}
            </a>
          )}
        </Modal>
      )}
    </>
  )
}
