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
        Почта нужна для входа. На сервере хранятся ваш профиль, записи и разборы. На чужом устройстве
        после просмотра откройте профиль и нажмите «Выйти».
      </p>
      <p>
        Если загрузка прервалась, в течение суток можно продолжить с того же места. После разбора
        на сервере остается видео для просмотра.
      </p>
      <p>
        Поток обрабатывает видео на своем сервере. Сейчас мы не используем записи для обучения моделей.
        Ваш выбор в профиле сохраняется отдельно.
      </p>
      <p>
        Матч можно удалить вместе с видео и разбором. Если удалить аккаунт, все записи и ссылки на клипы
        станут недоступны.
      </p>
    </>
  )
}
function Usage() {
  return (
    <>
      <p>Загружайте записи с согласия участников. Если на видео есть звук, он попадет и в клип.</p>
      <p>
        Клип может посмотреть и скачать любой, у кого есть ссылка. Если отозвать ссылку в разборе матча,
        скачанные копии останутся у получателей.
      </p>
      <p>
        {t.brand} считает очки по видео. Если исход розыгрыша неясен, счет остается прежним.
        Исправить его можно под видео.
      </p>
    </>
  )
}
export function Info({ credits = false, disabled = false }: { credits?: boolean; disabled?: boolean }) {
  const [selected, open] = useState<number | null>(null)
  return (
    <>
      <div className="infoLinks">
        {t.legal.slice(0, credits ? 3 : 2).map((text, i) => (
          <button type="button" key={text} disabled={disabled} onClick={() => open(i)}>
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
