# Публичные примеры

[Badminton klub Ljubljana, Zmagovalna točka Kaje Stanković za tretji naslov slovenske prvakinje](https://commons.wikimedia.org/wiki/File:Zmagovalna_to%C4%8Dka_Kaje_Stankovi%C4%87_za_tretji_naslov_slovenske_prvakinje.webm). Оригинал и фрагменты club.mp4, poster.webp, poster-800.webp, singles.mp4, 2.webp и 4.webp под [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Фрагменты укорочены, перекодированы в H.264 с цветовой субдискретизацией 4:2:0 без звука. Для небольших экранов при сборке делаем копию обложки шириной 800 пикселей. В архивном ролике club.mp4 изменены цвет, скорость и направление кадра по горизонтали. На стартовом экране ролик и обложки не загружаются.

[Hyruspex, Badmington Competition EuroGames 2 2023 in Wankdork, Bern](https://commons.wikimedia.org/wiki/File:Badmington_Competition_EuroGames_2_2023_in_Wankdork,_Bern.webm). Оригинал, doubles.mp4 и кадры 0.webp, 1.webp, 3.webp и 5.webp под [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Фрагмент укорочен, изменены размер и насыщенность, звук удалён. По этому фрагменту подготовлены следующие материалы под той же лицензией.

- [Второй розыгрыш](public/cover/point.mp4) с 17,700 по 22,733 с. 151 кадр H.264 без звука и титров. [Стоп-кадр](public/cover/finish.webp) представляет момент на 21,900 с. Пока загружается запись в примере, плеер показывает [подачу](public/cover/serve.webp) на 0,200 с или [удар](public/cover/reply.webp) на 21,200 с.
- [Общий план](public/cover/f2) и [положение игроков](src/components/cover/athletes.ts) для 3D-иллюстрации. Позиции и фазы шага привязаны к записи. Полёт, объём тел и ракурс камеры в анимации смоделированы. Высоту удара по одной записи не измеряем.
- В [пробном первом экране](src/app/concepts/coach) использованы [фрагмент](public/concepts/coach/step.mp4) и [стоп-кадр](public/concepts/coach/step.webp) того же второго розыгрыша. Кадр обрезан, скорость и цвет изменены, добавлены след волана и подсказка. Поза двойника и положение его ракетки смоделированы. На эти материалы распространяется та же [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Иллюстрации racket.webp и twin.webp созданы отдельно в ImageGen.
- В [подсказке о съёмке](src/components/cover/camera.tsx) использованы позы из того же розыгрыша. Игроки перемещены по площадке для наглядности. Камера поворачивается между двумя примерами кадрирования. Поворот и оба вида распространяются по той же лицензии [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

В [analysis.json](public/analysis.json) сохранён результат локального разбора doubles.mp4. Корт и четверых игроков находит тот же код, что и при загрузке матча. В [демопримере](../server/demo.py) вручную выбраны два игрока на ближней половине, добавлены советы к ударам на 3,8 и 21,2 с и размечены подачи и два исхода. Для пересборки запусти `python -m server.demo` из корня проекта в окружении приложения.

В кадре подаёт одна и та же спортсменка поочерёдно слева, справа и слева на 0,43, 17,90 и 34,73 с. Между подачами запись непрерывна. По смене поля подачи ближней пары первые два розыгрыша отнесены к выигранным. Третий оставлен без результата. Статистика отражает только этот фрагмент. Разбор шага во втором розыгрыше полезен и в выигранном очке. Рекомендация показывает, как успевать к сетке при коротком ответе.

## Дизайн-система «Поток»

[Обложки](src/app/concepts) открываются на `/concepts/`. За основу расположения заголовка и сцены взяли [пример Svelte на 21st.dev](https://21st.dev/community/sites?site=svelte.dev&section=02-section). Для появления текста и подсветки кнопки адаптировали [Blur Fade](https://magicui.design/docs/components/blur-fade) и [Shimmer Button](https://magicui.design/docs/components/shimmer-button) из Magic UI.

В [двух вариантах первого экрана](src/components/cover/composition.css) одна 3D-сцена. На главной полосы повторяют изгибы на упаковке. За основу взяли [Striped Pattern](https://magicui.design/docs/components/striped-pattern) из Magic UI. Для `/concepts/shadow/` сгенерировали [фон с тенью сетки](public/cover/f1/net-light.webp) в ImageGen. Волан и тубусы движутся отдельно от фона.

[Логотип «Потока»](public/brand/potok.svg) один для [шапки и кабинета](src/ui/common.tsx) и [печати на тубах](scripts/cover/print.mjs). Буквы нарисованы кривыми. Для эскизов использовали brandkit и ImageGen. Волан вписан в «К». Эту букву видно на [иконке вкладки](src/app/icon.svg) и на [ленте волана](src/components/cover/quill.ts).

Тубы, ракетку и отдельные воланы для первой сцены собирает [скрипт Blender](scripts/cover/equipment.py). [Камера](src/components/cover/opening.ts) перемещает каждый предмет отдельно. Основной волан и сетку браузер рисует на каждом кадре. Готовые материалы лежат в `public`. Для обычной сборки Blender не нужен.

Чтобы заново собрать предметы, из `web` запусти команды ниже. Понадобятся Chrome и Blender 5.2. На машине без OptiX укажи `--device CPU`.

```sh
node scripts/cover/print.mjs .next/gear
blender -b --factory-startup --python-exit-code 1 -P scripts/cover/equipment.py -- .next/gear open sealed wild hero flight loft --device OPTIX --samples 35
blender -b --factory-startup --python-exit-code 1 -P scripts/cover/equipment.py -- .next/gear racket --device OPTIX --samples 22
node scripts/cover/pack.mjs .next/gear
node scripts/cover/bake.mjs public/cover --studios
```

После смены надписи пересобери обе обертки, изображения туб и заставки. Сравнить шапку, тубы и анимацию можно на `/concepts/`. На локальном сервере запусти `npm run test:concepts` для проверки логотипа, скачивания SVG и прокрутки.

### Компоненты

- [Обложка «Подача»](src/components/cover) объединяет крупный план, общий план и запись. Браузер строит [волан и сетку](src/components/cover/quill.ts) по положению [камеры](src/components/cover/direction.ts) при прокрутке. [Корт и траектория](src/components/cover/paint.ts) движутся синхронно с [фигурками игроков](scripts/cover/studio.mjs). [WebGL 2](src/components/cover/projector.ts) рисует поверхности и освещение, а Earcut из Three.js разбивает контуры на треугольники. Если браузер не поддерживает WebGL или теряет контекст, [тот же рисунок](src/components/cover/brush.ts) строится через Canvas 2D. Чтобы заново собрать заставки и ракурсы игроков, установи зависимости из `web` и выполни в этом каталоге `npm run build:cover` с установленным Chrome. Управление видео и вопросы сделаны на [Base UI](https://base-ui.com/react/overview/quick-start) по паттернам [shadcn/ui Base](https://ui.shadcn.com/docs/components/base). [Сценарий и контрольные состояния](../docs/design/design-spec.md).

- [Analytics Bento](https://21st.dev/@romanvasnev/components/analytics-bento) Романа Васнева. Показываем, на каких ударах потеряны очки, и как сыграли на подаче и приёме. На карте можно выбрать игрока, посмотреть зоны и направления, отобрать ошибки по ударам и открыть нужный момент на видео.
- [Video Player](https://21st.dev/@preetsuthar17/components/video-player) из [HextaUI](https://github.com/preetsuthar17/hextaui). Управление адаптировано под собственную шкалу времени и разметку видео. Подсказка при наведении на шкалу основана на [Video Player от syeddhasnainn](https://21st.dev/@syeddhasnainn/components/video-player).
- [Motion Primitives](https://github.com/ibelick/motion-primitives) от ibelick. У [вкладок](https://21st.dev/@ibelick/components/animated-tabs) общий [фон](https://21st.dev/@ibelick/components/animated-background) и [переход между разделами](https://21st.dev/@ibelick/components/transition-panel). Для чисел, списка матчей, входа и логотипа использованы [Animated Number](https://21st.dev/@ibelick/components/animated-number), [Animated Group](https://21st.dev/@ibelick/components/animated-group), [Text Effect](https://21st.dev/@ibelick/components/text-effect) и [Text Shimmer](https://21st.dev/@ibelick/components/text-shimmer).
- При наведении на логотип по надписи проходит блик из [Animated Shiny Text от Magic UI](https://magicui.design/docs/components/animated-shiny-text). [Icon Swap](https://21st.dev/@ncdai/components/icon-swap) от [Chánh Đại](https://github.com/ncdai/chanhdai.com/tree/main/src/registry/components/icon-swap) переключает значки. Иконки взяты из [Lucide](https://lucide.dev/icons/) через lucide-react, как в Animated Tabs. Для блика используем контур того же SVG.
- [Underline Link](https://21st.dev/@balick/components/underline-link) от Balick. В совете по приёму ссылка открывает два розыгрыша для сравнения.
- На [3D-корте отчёта](src/components/net) используются матрицы и векторы [Three.js](https://threejs.org/) и векторная отрисовка SVG. Переключатель ракурса и шкала времени используют [Base UI](https://base-ui.com/react/overview/quick-start). У сцены нет внешних моделей и текстур.
- Полёт волана и высота над сеткой посчитаны для [учебных розыгрышей](src/ui/net-sample.ts). В [повторе с камеры](src/data/net-position.ts) координаты ног приводятся к метрам на плоскости корта. Для расчёта расстояния до сетки [фильтруем пропуски](src/data/tracking.ts). Высота полёта по видео не оценивается.
- [Компоненты](src/components/ui), [токены «Потока»](src/app/potok.tokens.css), [стили и Tailwind](src/app/globals.css), [лицензии](public/third-party.txt).
