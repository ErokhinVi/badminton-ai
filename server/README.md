# Badminton AI: сервер

FastAPI + SQLite + фоновая очередь разбора. Отдает API (`/api`), видео (`/media`) и собранный фронт (`/`).
Контракт данных: [`bai/schemas.py`](bai/schemas.py).

## Поставить

Нужны Python 3.11+ и ffmpeg (с ffprobe и libx264).

```bash
cd server
python -m venv .venv && . .venv/bin/activate
pip install -e '.[dev]'          # сервер и тесты
pip install -e '.[llm]'          # по желанию: живые тексты выводов через Claude
pip install -e '.[convert]'      # только чтобы перевести TrackNet в ONNX (torch)
```

## Скачать веса

```bash
python scripts/fetch_models.py                   # в ~/.cache/badminton-ai (или BAI_MODELS_DIR)
python scripts/fetch_models.py --from ~/Downloads # если архивы уже скачаны руками
```

Что качается:

| Файл | Модель | Лицензия | Откуда |
|---|---|---|---|
| `rtmo-m.onnx` | RTMO-m: люди и 17 точек скелета | Apache-2.0 | ONNX-архив OpenMMLab (как в rtmlib), зеркало Hugging Face `Tau-J/RTMPose` |
| `tracknetv3.onnx` | TrackNetV3: волан | MIT | `TrackNetV3_ckpts.zip` с Google Drive по ссылке из README `qaz812345/TrackNetV3`, переводится в ONNX через `bai.pipeline.shuttle.export_onnx` (нужен torch) |

Скрипт сверяет SHA-256 с файлами, на которых проверен пайплайн (`--no-verify`, если авторы перевыложили веса).
Если Google Drive не отдает файл, скачайте архив вручную и запустите с `--from`.
Веса в репозиторий не кладем.

## Запустить

```bash
python -m bai.cli serve --port 8000            # http://127.0.0.1:8000
```

Без весов сервер работает: загрузка, перекодирование, кадр настройки (без рамок людей), а разбор честно
заканчивается статусом `failed` с текстом, каких весов не хватает.

Фронт в разработке: `cd web && npm run dev` (порт 3000) проксирует `/api` и `/media` на сервер (rewrites в
`web/next.config.ts`). Если фронт ходит на сервер напрямую, при `BAI_DEV=1` API разрешает CORS с
`http://localhost:3000` (с cookie). В проде: `cd web && npm run build` кладет фронт в `web/out`, сервер отдает его с корня.

### Примеры и сброс

```bash
python scripts/make_examples.py --match m1     # отчет примера настоящим пайплайном (данные в /home/user/data)
python -m bai.cli import-example --id m1 --title "Матч 1: против двух девушек" --video IMG_6324.mov --report m1.json
python -m bai.cli export-demo        # статический набор для GitHub Pages и артефакта: web/public/demo
python -m bai.cli reset-dev          # стереть пользователей и их матчи, примеры остаются (--all: все)
```

Пример виден всем без входа, его нельзя менять или удалить через API. Видео перекодируется, если оно
не H.264 MP4 до 720p.

`export-demo` берет готовые примеры из базы и для каждого пишет `{id}.json`, `{id}.mp4` (отрывок ~3 минуты
с 8–15 розыгрышами, 720p H.264 crf 28, faststart, до 25 МБ), постер `{id}.jpg` и общий `index.json`.
Времена в отчете сдвинуты к началу отрывка, розыгрыши вне него убраны, счет, статистика и выводы по всему
матчу; поле `demo_window` честно говорит, что видео — отрывок. Видео в git не кладем (`web/public/demo/*.mp4`
в `.gitignore`).

### Разбор из командной строки

```bash
python -m bai.pipeline.run видео.mov setup.json --t 110.5 --work work/ --out отчет.json --models ~/.cache/badminton-ai
```

`setup.json` — `SetupIn` (клики и точки корта `court_points` или 4 угла `court`), `--t` — момент кадра настройки. Промежуточные результаты лежат
в `work/` (`players.npz`, `shuttle.npz`, `features.npz`, `camera.json`, `tracks.npz`): повторный запуск
их не пересчитывает, а при других углах или кликах пересчитывает только камеру и треки.

## Переменные окружения

| Переменная | По умолчанию | Что это |
|---|---|---|
| `BAI_DATA_DIR` | `./data` | база `bai.sqlite3`, файлы матчей `matches/{id}/` |
| `BAI_MODELS_DIR` | `~/.cache/badminton-ai` | веса моделей |
| `BAI_SMTP_HOST`, `BAI_SMTP_PORT`, `BAI_SMTP_USER`, `BAI_SMTP_PASSWORD`, `BAI_SMTP_FROM` | нет, `587` | почта для кодов входа (465 = SSL, иначе STARTTLS, если сервер умеет) |
| `BAI_PUBLIC_URL` | пусто | адрес сайта: ссылка в письме, абсолютные ссылки на `/media`, Secure-cookie при `https://` |
| `BAI_WEB_DIR` | `../web/out` | собранный фронт; если папки нет, отдаем только API |
| `BAI_MAX_UPLOAD_GB` | `8` | предел размера видео |
| `BAI_DEV` | `1` | разработка: CORS для localhost:3000, код входа в ответе (`dev_code`), если SMTP не задан. **В проде ставьте `0`** |
| `BAI_FFMPEG_THREADS` | `0` (авто) | потоки ffmpeg при перекодировании |
| `BAI_LLM_ADVICE` | `0` | `1`: переписать выводы отчета живым языком через Claude, один запрос на матч |
| `BAI_LLM_MODEL` | `claude-opus-5-5` | модель для выводов |
| `ANTHROPIC_API_KEY` | нет | ключ для `BAI_LLM_ADVICE=1` (или `ant auth login`, SDK подхватит профиль) |

Без SMTP и с `BAI_DEV=0` вход по почте отвечает 503: код в ответе в проде означал бы вход в чужой аккаунт.

## Как устроено

- `bai/api/`: роуты. Вход: код из 6 цифр живет 10 минут, хранится как HMAC, 5 неверных попыток сжигают код,
  не больше 5 кодов в час на адрес. Сессия в httpOnly cookie `bai_session` (SameSite=Lax, 30 дней).
- Загрузка `POST /api/matches` пишет файл на диск по кускам (в памяти только маленькие поля формы),
  проверяет его ffprobe и сразу отвечает. Дальше в отдельном потоке (`bai/prepare.py`): H.264 720p для браузера
  (crf 24, veryfast, `-g 60`, faststart, AAC 96k), `poster.jpg`, кадр `setup.jpg`, где видно 2–4 людей в нижней
  половине кадра (RTMO-m на 8 кадрах), рамки и точки стоп, подсказка углов корта `court.guess_court`.
- Очередь разбора (`bai/worker.py`): один поток, статус в SQLite. `queued → processing → ready/failed`; после
  перезапуска `processing` снова `queued`. Вызывает `bai.pipeline.run.analyze(...)` с исходным видео.
- Разбор (`bai/pipeline/run.py`): игроки RTMO-m (5 кадров/с) → камера и корт по кликам настройки → треки
  игроков и стороны команд → волан TrackNetV3 → розыгрыши (`rallies.py`) → отчет (`report.py`). Доли прогресса
  по замеру: игроки 0.45, камера, корт и треки 0.1, волан 0.4, остальное 0.05. Замер: 3 минуты видео
  на CPU с 4 ядрами, занятом соседними задачами, разбирались 31 минуту (игроки 14, камера и треки 3, волан 13.5,
  розыгрыши и отчет меньше минуты). Почти все время уходит на волан и игроков.
- Отчет (`bai/pipeline/report.py`): половины корта переводятся в «мы/они» по сторонам команд, координаты
  разворачиваются так, что мы всегда на x < 6.7. Геймы — по смене сторон (и по счету после длинной паузы),
  победителя с уверенностью ниже 0.4 не берем, счет после неизвестного розыгрыша помечен как примерный.
  Выводы только при n ≥ 5 (по зонам падения — от 8), каждый с цифрой, номерами розыгрышей и упражнением.
  Доли ошибок считаются среди проигранных розыгрышей, где виден конец: неизвестный конец мог быть любым.
- Статусы матча: `uploading` (принят, готовим видео) → `needs_setup` → `queued` → `processing` → `ready` / `failed`.

## Тесты

```bash
python -m pytest tests -q
```
