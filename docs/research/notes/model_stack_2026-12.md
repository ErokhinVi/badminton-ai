# Стек моделей: что актуально на декабрь 2026

Проверено 12.12.2026. Лицензии сверены по файлу LICENSE в репозитории, где он есть.
Цифры точности взяты из статей и README и почти все получены на трансляциях BWF, не на любительском телефонном видео.

## 1. Трекинг волана

Вывод: линия TrackNet уперлась в потолок бенчмарка, V3, V4 и V5 отличаются меньше чем на 1 п.п. F1.
Выбор определяют лицензия, наличие весов, перенос на телефон и дообучение на своем видео.

| Модель | Год, площадка | Точность (датасет TrackNetV2/V3, F1) | Лицензия, код | Вердикт |
|---|---|---|---|---|
| TrackNetV3 | ACM MM Asia 2023 | 97.64 (по таблице V5), 98.56 в README | MIT, код и веса | База |
| TrackNetV4 | ICASSP 2025 | 97.99 (по таблице V5) | MIT, TensorFlow, веса для V2-варианта, модуль для V3 | Берем модуль motion attention |
| TrackNetV5 (NYCU, Chang, Wang, Huang) | ICIP 2026 | 98.47, Lite (2.58 млн параметров) 98.06 | Код и веса есть, лицензии нет | Ориентир, в продукт нельзя без разрешения авторов |
| TrackNetV5 (Tang и др., arXiv 2512.02789) | препринт | 98.59 на теннисном датасете TrackNetV2 | Кода нет | Ориентир |
| WASB-SBDT (NTT) | BMVC 2023 | кросс-спортивный бейзлайн | MIT | Второй кандидат, его использует TactiPlay (2026) |

Источники:
- TrackNetV4: [arXiv 2409.14543](https://arxiv.org/abs/2409.14543), [сайт](https://tracknetv4.github.io), [код](https://github.com/TrackNetV4/TrackNetV4) (LICENSE: MIT)
- TrackNetV5 (NYCU): [PDF](https://people.cs.nycu.edu.tw/~yushuen/data/TracknetV5_26.pdf), [код](https://github.com/gino6178/TrackNetV5) (README: ICIP 2026, файла LICENSE нет)
- TrackNetV5 (Tang и др.): [arXiv 2512.02789](https://arxiv.org/abs/2512.02789)
- TrackNetV3: [код](https://github.com/qaz812345/TrackNetV3) (MIT, лицензия покрывает и веса)
- WASB-SBDT: [код](https://github.com/nttcom/WASB-SBDT) (MIT)
- Порт TrackNetV3 в Core ML: [gericapo98/tracknet-coreml](https://github.com/gericapo98/tracknet-coreml) (MIT, без замеров на iPhone)
- Реестр открытых бадминтонных моделей (срез 04.12.2026): [Spherely/awesome-badminton-ai](https://github.com/Spherely/awesome-badminton-ai)

Почему главное дообучение: в теннисном исследовании 2026 года готовые E2E-Spot и T-DEED дали F1 на отскоках 0.98 на трансляции и 0.13 и 0.00 на телефонном ракурсе. Дообучение подняло телефонный ракурс до 0.60. — [arXiv 2610.38042](https://arxiv.org/pdf/2610.38042)

## 2. Детекция игроков

| Модель | Лицензия | Комментарий |
|---|---|---|
| RF-DETR N / S / M / L | Apache-2.0 | ICLR 2026. COCO AP 48.4 / 53.0 / 54.7 / 56.5 при 2.3 / 3.5 / 4.4 / 6.8 мс на T4 (TensorRT FP16). Есть сегментация и preview-модель ключевых точек. |
| RF-DETR XL / 2XL, Atto / Femto / Pico | Roboflow PML 1.0 | Не Apache, отдельная лицензия |
| D-FINE, RT-DETR | Apache-2.0 | Запасные |
| DEIMv2 | Некоммерческая (2026) | Нельзя |
| Ultralytics YOLO11 / YOLO26 | AGPL-3.0 или платная | Нельзя без покупки |

Источники: [RF-DETR](https://github.com/roboflow/rf-detr), [статья ICLR 2026](https://arxiv.org/pdf/2511.09554v2), [D-FINE](https://github.com/Peterande/D-FINE) (Apache-2.0), [RT-DETR](https://github.com/lyuwenyu/RT-DETR) (Apache-2.0), [DEIMv2 LICENSE](https://github.com/Intellindust-AI-Lab/DEIMv2) (только некоммерческое использование).

## 3. Трекинг игроков и кто есть кто в паре

- [roboflow/trackers](https://github.com/roboflow/trackers): Apache-2.0, переписанные с нуля SORT, ByteTrack, OC-SORT, BoT-SORT, C-BIoU, McByte. Прямо позиционируется как замена BoxMOT (AGPL).
- McByte++ (2026, [arXiv 2608.15688](https://arxiv.org/html/2608.15688), [код](https://github.com/tstanczyk95/McBytePlusPlus), Apache-2.0): ByteTrack плюс маски EdgeTAM и re-ID OSNet, без обучения. SportsMOT test: HOTA 79.9 и IDF1 83.6 онлайн, 81.5 и 86.0 офлайн. ByteTrack 62.1 и 69.1, Deep-EIoU 77.2 и 79.8. Скорость около 14.6 кадров в секунду на SportsMOT, то есть это облако, не телефон.
- [EdgeTAM](https://github.com/facebookresearch/EdgeTAM) и [SAM 2](https://github.com/facebookresearch/sam2): Apache-2.0. [SAM 3](https://github.com/facebookresearch/sam3): своя лицензия SAM, бесплатная и с коммерцией, но с ограничениями (военное применение, санкции, запрет обратной разработки).
- Re-ID OSNet: [deep-person-reid](https://github.com/KaiyangZhou/deep-person-reid), MIT.
- Нельзя: [BoxMOT](https://github.com/mikel-brostrom/boxmot), AGPL-3.0.

Для пары в бадминтоне опубликованных метрик подмены ID нет. Наше преимущество в правилах корта: ровно четыре человека, по двое на стороне, стороны меняются только между геймами, так что задача сводится к различению двух партнеров на одной половине.

## 4. Поза

- RTMPose / RTMW: Apache-2.0. RTMPose-s 72.2 AP при 13.9 мс на Snapdragon 865 (ncnn). Запуск через [rtmlib](https://github.com/Tau-J/rtmlib) (Apache-2.0), без MMPose.
- [MMPose](https://github.com/open-mmlab/mmpose/releases): последний релиз 1.3.2 от 12.07.2024. Фреймворк фактически заморожен, поэтому зависеть от него не стоит.
- RF-DETR Keypoint (preview): Apache-2.0, 71.8 AP при 9.7 мс на T4. Кандидат на одну модель для детекции и позы.
- ViTPose++: Apache-2.0, для облачного разбора техники.
- Нельзя: Sapiens (CC BY-NC 4.0), YOLO26-pose (AGPL), OpenPose и AlphaPose (некоммерческие).
- 3D позже: [SAM 3D Body](https://huggingface.co/facebook/sam-3d-body-dinov3), лицензия SAM.

Сводка с цифрами: [Fora Soft, 2026](https://www.forasoft.com/learn/ai-for-video-engineering/articles-ai/openpose-mediapipe-rtmpose-pose-tracking).

## 5. Корт

- [CourtKeyNet](https://github.com/adithyanraj03/CourtKeyNet): MIT, статья 2026 года в ScienceDirect, датасет бадминтонных кортов и веса открыты.
- [PnLCalib](https://arxiv.org/pdf/2404.08401) (CVIU 2026): сильная регистрация поля по точкам и линиям, но код под GPL, и обучена на футболе.
- [Unified Sports Field Registration with Lens Distortion](https://openaccess.thecvf.com/content/CVPR2026W/CVsports/papers/Theiner_Unified_Sports_Field_Registration_with_Lens_Distortion_Modeling_CVPRW_2026_paper.pdf) (CVPRW 2026): учитывает дисторсию, важно для широкоугольной камеры телефона. Идея для нашей калибровки.

## 6. Нарезка розыгрышей, удары, «кто ударил»

- Готовые споттеры событий E2E-Spot и T-DEED не переносятся на телефон без дообучения (см. раздел 1). Схема без обучения поверх трека мяча и позы (RallyArb) держит F1 выше 0.8 на телефонных клипах. — [arXiv 2610.38042](https://arxiv.org/pdf/2610.38042), код [MIT](https://github.com/David-dsv/tennis-bounce-hit-benchmark)
- TactiPlay (2026, [arXiv 2607.27125](https://arxiv.org/html/2607.27125v1)): любительский бадминтон, одиночка, камера сверху. Волан WASB, удары по геометрии траектории (точность 0.71, полнота 0.72), «кто ударил» по расстоянию от волана до руки (77.9%), границы розыгрышей через VLM (75%). Тип удара через VLM пришлось править вручную. Пары оставлены на будущее.
- Звук удара как сигнал для нарезки используют открытые приложения, например [BadmintonStudio](https://github.com/balabooooo/BadmintonStudio) (MIT, 2026): движение игроков, движение в кадре, звук удара и траектория волана.
- BST, классификатор типа удара (CVPRW 2026): [код](https://github.com/Va6lue/BST-Badminton-Stroke-type-Transformer), MIT.
- RacketVision (AAAI 2026), мяч и поза ракетки для трех видов спорта: [код](https://github.com/OrcustD/RacketVision), MIT.
- DShuttleNet (октябрь 2026, [arXiv 2610.14016](https://arxiv.org/html/2610.14016)): 58 парных матчей BWF 2022-2025, 4483 розыгрыша, 54 141 удар, на каждый удар «кто ударил» и координаты четверых и волана. Лежит на Kaggle, лицензия не указана. Бейзлайнов по «кто ударил» нет.
- Сравнение со старой цифрой: в работе 2025 года ([arXiv 2508.13507](https://arxiv.org/html/2508.13507v1)) детекция удара в паре 0.67 против 0.86 в одиночке.

## 7. LLM и VLM

Цены за 1 млн токенов, вход и выход:

| Модель | Цена | Комментарий |
|---|---|---|
| Claude Sonnet 5.5 | $2 / $10 | Основной кандидат для текста отчета |
| Claude Haiku 5.5 | $0.10 / $0.50 | Дешевый режим, до 100 тыс. токенов на запрос |
| Claude Opus 5.5 | $4 / $20 | Если Sonnet не хватит по качеству |
| Gemini 3.8 Flash | $0.75 / $3.75 | С 1.01.2027 цена удваивается |
| Gemini 3.1 Flash-Lite | $0.25 / $1.50 | |
| Qwen3.5, Qwen4-35B-A3B, Gemma 4 | Apache-2.0, свой хостинг | Если понадобится не отдавать данные наружу |

Источники: цены Claude по документации Anthropic на ноябрь 2026, [цены Gemini](https://www.morphllm.com/gemini-api-pricing) (проверены 30.11.2026), [обзор открытых моделей](https://geotoolbox.ai/blog/best-open-source-llms) (декабрь 2026).

Видео целиком в VLM по-прежнему ненадежно:
- FBBench (2025): Gemini 2.5 Pro около 36%, GPT-4.1 около 31%. — [arXiv 2508.07554](https://arxiv.org/html/2508.07554)
- DoublesEval (2026), тактика в профессиональных парах: Qwen2.5-VL, Qwen3-VL, VideoLLaMA3, Molmo2 дают 27.6-32.3%, даже с улучшениями ниже 40%. — [arXiv 2608.24439](https://arxiv.org/pdf/2608.24439)
- Теннис, 2026: Gemini 3.8 Flash находит отскоки с F1 0.42-0.53, Qwen3-VL-235B 0.10-0.22. — [arXiv 2610.38042](https://arxiv.org/pdf/2610.38042)

Прикидка на отчет: 10 тыс. токенов фактов на входе и 2 тыс. на выходе. Sonnet 5.5 около $0.04, Gemini 3.8 Flash около $0.015, Haiku 5.5 около $0.002.

## Что не проверено

- Скорость и нагрев любой модели трекинга волана на iPhone и Android.
- Лицензии датасетов ShuttleSet, FineBadminton, DShuttleNet.
- Экспорт RF-DETR в Core ML и TFLite (в README описан только TensorRT).
- Цены OpenAI на декабрь 2026 не сравнивались: слой LLM делаем независимым от провайдера, сравним на своих отчетах.
