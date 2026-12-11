# Mobile (phone-camera) AI video analysis apps for badminton: competitive landscape, late 2026

Research date: 2026-12-11. Main sources: App Store listings (fetched directly), vendor sites, and two 2026 roundups (aitoolsbakery.com, updated 2026-12-07; ai-sportstrainer.com, updated 2026-11-25, written by a vendor). Reddit could not be accessed (the crawler is blocked), and Google Play pages returned no body text, so Android download counts come only from secondary sources. All accuracy and feature statements below are DEVELOPER CLAIMS unless marked otherwise. No independent accuracy benchmark of any consumer badminton app was found.

## Q1. Which apps exist, who makes them, when were they launched, and on which platforms?

### Takeaway
The market is crowded and fragmented. There are roughly 25 small apps, almost all launched 2024–2026 by solo developers or tiny studios in Taiwan, mainland China, Japan, France, India, Estonia and Canada. None has meaningful public traction: US App Store review counts are in the 0–33 range. The largest player by self-reported data is a web-first service (Get Good At Badminton) built on top of a 53K-subscriber YouTube channel, not a pure app. Several "different" apps share one developer (Spherely and 小球圈 come from the same Beijing company; BadmintonPeak and Badminton Analyst both come from IncubusLab).

### Cited Findings

**Full-match analysis (court camera behind the baseline)**
- **Bdmntn**: developer Yu-Wen Kuo (Taiwan, based on the Traditional-Chinese-only UI). iPhone only, iOS 18.5+. v1.0 on 2025-07-21; v2.0 (Oct 2026) was a "full rebuild" that REMOVED shot-type classification and shuttle trajectories. Free, no IAP, 5.0 from 1 rating. — [App Store](https://apps.apple.com/us/app/bdmntn/id6748837952)
- Bdmntn's dev said the removed features were "not accurate enough on everyday amateur footage" — [aitoolsbakery roundup](https://aitoolsbakery.com/?p=20201)
- **Get Good At Badminton (GGAB)**: Shan Enterprises Inc. Web, iPhone and Android. Upload a match, mark the players, and the service tracks "every rally and shot" (who hit it, shot type, how the rally ended). Supports MD/WD/XD doubles. Turnaround is "at least 24 hours". There is also an MCP server for connecting Claude/ChatGPT to the user's data. — [getgoodatbadminton.com](https://www.getgoodatbadminton.com/)
- **goSmash**: maker not named on the site; NVIDIA Inception badge. App Store + Google Play links, but also a "Get Early Access" CTA. Claims 9 shot types, shuttle trajectory + smash speed, 17-joint pose, doubles heatmaps, doubles Elo. Mentions "GPU workers" (suggests cloud processing). The traction counters on the site show zeros. — [gosmash.app](https://gosmash.app/)
- **BADPRO+ (BadProPlus)**: BadProPlus OU (an Estonian company form). iPhone (also Mac/visionOS). v1.0 Jan 20, v2.4 Aug 2 (year not shown; 2026 implied). Claims real-time shot detection (smash/drop/lob/defense), error heatmaps, training plans; "founded by an Olympic badminton athlete and a Microsoft engineer" (unnamed). Pro+ costs $24.99/month. Not enough ratings to display. — [App Store](https://apps.apple.com/us/app/badproplus/id6746172500)
- BADPRO+ claims "99% Accuracy" with no method given and no named founders; the roundup does not recommend it — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **Apus Vision**: iPhone, free with IAP. Claims shot speed/placement/accuracy tracking, automated stats and scoreboard overlay, dead-time trimming and highlights, court-line recognition, and an "AI Rating" (estimates your level from an uploaded video). Listed in the Barbados/Israel/Mexico storefronts. — [App Store (bb)](https://apps.apple.com/bb/app/apus-vision/id6504573124)
- Apus Vision "did not appear in the US App Store" in Dec 2026, and the Mexico listing URL returned 404 when I fetched it, so it may have been pulled or region-limited — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **T-Bad**: maker not named; Thai storefront/Thai text (inferred Thailand). App on iOS/Android; the AI video tool is web-based and in beta. Film a rally from behind or beside the court; it tracks the shuttle and all 4 players, identifies shots, and outputs shuttle speed, heatmaps, distance and top running speed. "All numbers are estimates". Free for T-Bad members. — [tbadapp.com](https://tbadapp.com/en/ai-video)
- **PlayStat.ai**: GVCC Solutions, Bengaluru. iOS + Android. Live scoring/tournaments plus an AI Coach (upload a match for tactical analysis; paid tiers add pose and shuttle tracking). v0.0.31 on 2026-12-01. Android 100+ downloads; no US ratings. Claude is named as the AI provider. — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **Clutch**: Clutch ApS, Copenhagen. Fixed club court cameras (scan a QR code to record), not phone footage. Replays, winners/errors, shot speed, distance. Android 10K+ downloads; iOS 3.7 from 3 US ratings. The website now focuses on padel. — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)

**Rally cutting / highlight editors (most numerous category)**
- **Rallysis**: iPhone only, offline/on-device, no account. Splits 50–70 min recordings into rallies (0.1 s adjustment), auto court calibration (v1.1.0), singles 9-zone heatmaps, doubles A/B positioning and partner-spacing metrics, 3×3 court-gap analysis. Maker unnamed (the feedback link points to GitHub "HanqingLee"). — [rallysis.asia](https://rallysis.asia/)
- **RallyShot**: iPhone/iPad, "Android coming soon". AI-suggested rallies, scoring, export. 5.0 from 6 US ratings. The listing admits "AI suggestions may need correction". — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **RallyCut**: independent dev, iOS + Mac, AI "runs completely offline on your device", scoring and merged exports. 5.0 from 2 US ratings. Labels are partly in Chinese. — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **Velox – Racquet Rally Cut** (now "Velox: Racquet Sports Studio" on Play): Android, multi-racquet-sport auto rally clipping. Pay-per-use "Carats" for AI analysis. — [Google Play (title only)](https://play.google.com/store/apps/details?id=com.velox.rallycut&hl=en_US); feature summary via [search snippet of the same listing](https://play.google.com/store/apps/details?id=com.velox.rallycut&hl=en_US)
- **Spherely**: Beijing Guangyue Jishu Intelligent Technology Co. (北京光跃极枢智能科技). iPhone, Android, HarmonyOS. Finds singles and doubles rallies, skips pickup gaps, gives stroke feedback from clips; "depth varies by app version". Paid plans, prices in-app. Also maintains the "awesome-badminton-ai" GitHub registry, which promotes its own app. — [playspherely.com](https://www.playspherely.com/badminton/app/); [GitHub registry](https://github.com/Spherely/awesome-badminton-ai)
- **小球圈 (Xiaoqiuquan) – AI教练与运动记录**: SAME Beijing Guangyue Jishu developer. Multi-sport (badminton, tennis, table tennis). AI rally recognition and auto highlight reels; the AI coach is mostly tennis-oriented. 4.2 from 13 ratings (US store, zh). Pro $9.99/month or $59.99/year (¥68/¥398) plus diamond packs from $1.99 to $179.99. v1.8.13. — [App Store](https://apps.apple.com/us/app/%E5%B0%8F%E7%90%83%E5%9C%88-ai%E6%95%99%E7%BB%83%E4%B8%8E%E8%BF%90%E5%8A%A8%E8%AE%B0%E5%BD%95/id6743446008?l=zh-Hans-CN)
- Other Chinese-language rally clippers on the App Store: **剪球** (on-device, offline rally cutting), **好球剪辑 / BestRally** (rally detection plus per-rally shot count and intensity), **一拍 – AI羽毛球教练** (training recorder; warns that results depend on angle, occlusion and clarity), **羽智助手**, **多练 / duolian.cc** (web rally splitter plus skeleton comparison app) — [剪球](https://apps.apple.com/cn/app/%E5%89%AA%E7%90%83-%E7%BE%BD%E6%AF%9B%E7%90%83%E6%99%BA%E8%83%BD%E5%89%AA%E8%BE%91/id6752290110), [好球剪辑](https://apps.apple.com/nz/app/%E5%A5%BD%E7%90%83%E5%89%AA%E8%BE%91-%E7%BE%BD%E6%AF%9B%E7%90%83%E8%BF%90%E5%8A%A8%E8%A7%86%E9%A2%91ai%E5%88%86%E6%9E%90%E5%89%AA%E8%BE%91/id6805920477), [一拍](https://apps.apple.com/us/app/%E4%B8%80%E6%8B%8D-ai%E7%BE%BD%E6%AF%9B%E7%90%83%E6%95%99%E7%BB%83/id6808562857?l=zh-Hans-CN), [羽智助手](https://apps.apple.com/cn/app/%E7%BE%BD%E6%99%BA%E5%8A%A9%E6%89%8B/id6802470283), [duolian.cc](https://duolian.cc/)
- Also listed in a third-party registry: **SportsReflector** (posture/stroke feedback), **SportArc** (badminton auto-cut; coaching is table-tennis-focused), **Aero AI** (multi-sport highlights) — [GitHub registry](https://github.com/Spherely/awesome-badminton-ai); [aitoolsbakery](https://aitoolsbakery.com/?p=20201)

**Single-stroke form check / "AI coach" (pose plus LLM text)**
- **ShuttleCoach / Shuttle Coach** (formerly ShuttleAI): dev Mizuki Kato (Japan). iOS + Android (com.shuttleai.shuttle_ai). On-device pose tracking measures elbow/shoulder/knee angles; AI comments on the form; practice log, daily practice menu; free monthly allowance per AI feature. — [App Store](https://apps.apple.com/ch/app/shuttlecoach-badminton-coach/id6772496961?l=en-GB); [Google Play](https://play.google.com/store/apps/details?id=com.shuttleai.shuttle_ai&hl=en_US)
- **ABC Badminton AI Coach / ABC 羽球 AI 教練**: Android (com.goforone365.abc) + iOS (Taiwan-style naming). Upload a video and get detected rallies, movement and technical signals, an estimated level range, a 7-star ability chart, a training menu and a highlight video. "Swing Lab" takes a 5–10 s swing clip. Disclaimer: pose output is "not medical diagnosis". — [Google Play](https://play.google.com/store/apps/details?id=com.goforone365.abc&hl=en); [App Store](https://apps.apple.com/sv/app/abc-%E7%BE%BD%E7%90%83-ai-%E6%95%99%E7%B7%B4/id6804270034?l=en-GB&platform=watch). Note: an unrelated NYCU thesis is also titled "ABC: AI Badminton Coach" (3D camera plus AIoT shuttle feeder) — [NYCU](https://thesis.lib.nycu.edu.tw/handle/20.500.14371/4387)
- **AI Badminton Coach: Form Check** (a regional listing of "AI Sports Coach: Form Check"): dev Haruto Watanabe (Japan). iOS 16.4+ / Android, multi-sport (50+). One-player clip ≤30 s, 5 movement metrics, written notes, drills, AI chat. Free for 2 lifetime analyses; Premium $12.99/month or $62/year. — [ai-sportstrainer.com (vendor's own comparison)](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps); [Google Play](https://play.google.com/store/apps/details?id=com.harutowatanabe.mealier&hl=en&gl=US&listing=us-badminton)
- **Badminton Analyst**: IncubusLab (France), iOS, 11 languages. Analyses a ≤2 min clip around a user question (footwork, balance, positioning, tactics). First analysis free, then €2.99/month. Video goes to an unnamed third-party AI provider and is deleted after 30 days. No US ratings. — [App Store](https://apps.apple.com/app/id6792478568); [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- **BadmintonPeak**: also IncubusLab (footer "© 2026 BadmintonPeak · IncubusLab"). Web/iOS/Android. Annotated video, report, "one correction per point", comparison with the next video. First report free (≤2 min), 10 coach messages/month free. — [badmintonpeak.com](https://badmintonpeak.com/en/badminton-game-analysis-app)
- **Badmi**: web/iOS/Android, single-shot technique (footwork, swing, contact) — [badmi.co](https://badmi.co/) (search snippet only, page not fetched)
- **Court Rally**: multi-racquet AI match analysis, highlights, training plans — [courtrally.fun](https://www.courtrally.fun/) (not fetched)
- Generic coach video tools that are also used for badminton (no badminton AI): OnForm, CoachNow (AI skeleton overlay), myDartfish Express, SlowMo, Kinovea — [ai-sportstrainer.com](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps); [GitHub registry](https://github.com/Spherely/awesome-badminton-ai)

**Single-metric tools**
- **Smashspeed: Badminton Tracker**: iOS (iOS 17+) and Android; website smashspeed.ca (Canada). Upload a side-view clip of a smash to get frame-by-frame speed and angle, peak/average speed, consistency over time, shareable stat card, global leaderboard. On-device detection. Free; Smashspeed+ from $0.99/month on some storefronts. Developer listed as "Mayi Tian" in one mirror. — [App Store](https://apps.apple.com/app/6748543435); [Product Hunt](https://www.producthunt.com/products/smashspeed/launches); [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Related arXiv preprint (Sept 2025, sole author Diwen Huang, "independent research"): smartphone smash-speed estimator using a custom YOLOv5 plus a Kalman filter. The abstract does not name the app, so its link to Smashspeed is unconfirmed. — [arXiv 2509.05334](https://arxiv.org/abs/2509.05334v1)
- Earlier apps: **MySmash** (smash speed, App Store id1587153908) — [App Store](https://apps.apple.com/ng/app/mysmash/id1587153908)

**Pro-level / installed systems (the "Kinexon-like" tier, not phone apps)**
- Hawk-Eye Innovations: multi-camera tracking behind BWF Instant Review and 3D replays. PlaySight SmartCourt: connected court capture/streaming. Dartfish: used by some federations. — [GitHub registry](https://github.com/Spherely/awesome-badminton-ai)
- Clutch (club court cameras, €129–179 per court per month) — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)

### Inferences
- Launch clustering: App Store IDs 67xx–68xx (Bdmntn 6748…, Smashspeed 6748…, BADPRO+ 6746…, ShuttleCoach 6772…, Badminton Analyst 6792…, ABC 6804…, 一拍 6808…) correspond to submissions from mid-2025 through late 2026. The wave started in 2025, and many apps are under 12 months old.
- The market has no brand leader. Strong Asian badminton markets (China, Taiwan, Japan, Malaysia/Indonesia, India, Thailand) each have a local indie app, but none has crossed over globally.
- Bdmntn removing its own shot classifier in v2.0 is the strongest public signal that shot-type classification from a single amateur phone camera is still not reliable in production.

### Gaps
- No Google Play download/rating figures could be fetched directly (pages returned only titles). The only Android figures (Smashspeed 10K+, Clutch 10K+, PlayStat 100+) come from the aitoolsbakery roundup.
- Developer identity and launch date are unknown for goSmash, Apus Vision, T-Bad, RallyShot and Velox.
- I found no badminton app from the Li-Ning, Yonex or Victor ecosystems that offers phone-camera video analysis (see Q5 for Victor's sensor).
- Reddit r/badminton is not reachable by this crawler, so I have no community sentiment on which app people actually use.

## Q2. Features: shot classification, shuttle tracking, pose, court mapping, rally cutting, stats, highlights, coaching, doubles, on-device vs cloud

### Takeaway
There are three archetypes. (1) Rally cutters: on-device, cheap or free, the most mature and the only category with honest accuracy disclaimers. (2) Form checkers: pose estimation on a short single-player clip plus LLM-written advice, usually cloud-based. (3) Full-match "pro stats" apps that claim shot types, shuttle tracking and doubles, either with no validation (goSmash, BADPRO+, Apus Vision) or with a slow, likely human-assisted queue (GGAB, ≥24 h). Nobody publicly delivers validated, real-time, on-phone shot classification plus shuttle tracking for doubles.

### Cited Findings
- Rally detection / dead-time removal is offered by Bdmntn, Rallysis, RallyShot, RallyCut, Velox, Spherely, 小球圈, 剪球, 好球剪辑, Apus Vision, ABC — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952); [Rallysis](https://rallysis.asia/); [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [Chinese App Store results](https://apps.apple.com/cn/app/%E5%89%AA%E7%90%83-%E7%BE%BD%E6%AF%9B%E7%90%83%E6%99%BA%E8%83%BD%E5%89%AA%E8%BE%91/id6752290110)
- On-device / offline processing: Bdmntn (Apple Neural Engine, no upload, no account), Rallysis, RallyCut, 剪球, Smashspeed (detection on the phone), ShuttleCoach (pose on the phone) — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952); [Rallysis](https://rallysis.asia/); [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [ShuttleCoach](https://apps.apple.com/ch/app/shuttlecoach-badminton-coach/id6772496961?l=en-GB)
- Cloud / upload: GGAB (upload or YouTube/Drive/Dropbox link, ≥24 h queue, token-metered), goSmash ("GPU workers"), Badminton Analyst (third-party AI provider), PlayStat (Claude), T-Bad (web upload) — [GGAB](https://www.getgoodatbadminton.com/); [goSmash](https://gosmash.app/); [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [T-Bad](https://tbadapp.com/en/ai-video)
- Court mapping and minimap: Bdmntn shows a top-down court with player positions, hitter, shuttle origin/destination zones. Rallysis offers 9-zone singles heatmaps, doubles A/B heatmaps and partner spacing — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952); [Rallysis](https://rallysis.asia/)
- Shot-type classification (claims): goSmash (9 types), GGAB (net/smash/spin net/lift/clear/drop/drive/block/kill), BADPRO+ (smash/drop/lob/defense), T-Bad ("identifies shots"). Explicitly NOT offered: Bdmntn v2 — [goSmash](https://gosmash.app/); [GGAB](https://www.getgoodatbadminton.com/); [BADPRO+](https://apps.apple.com/us/app/badproplus/id6746172500); [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952)
- Shuttle tracking / speed (claims): Smashspeed (single smash, side view), goSmash, T-Bad, Apus Vision, PlayStat paid tiers — sources as above
- Doubles: claimed by GGAB (per-player tagging, serve/receive, pair share), goSmash (partner heatmaps, doubles Elo), Rallysis (A/B heatmaps), Spherely (rally detection), T-Bad (4 players), Bdmntn (up to 4 players detected) — [GGAB](https://www.getgoodatbadminton.com/); [goSmash](https://gosmash.app/); [Rallysis](https://rallysis.asia/); [T-Bad](https://tbadapp.com/en/ai-video); [Bdmntn search snippet](https://apps.apple.com/app/id6748837952)
- Coaching output is LLM text plus drills in: BadmintonPeak/Badminton Analyst, AI Sports Coach Form Check, ShuttleCoach, ABC, 小球圈, PlayStat, GGAB ("Ask GGAB", MCP connector to Claude/ChatGPT) — [BadmintonPeak](https://badmintonpeak.com/en/badminton-game-analysis-app); [ai-sportstrainer](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps); [GGAB](https://www.getgoodatbadminton.com/)
- Level estimation: Apus Vision "AI Rating", ABC "estimated level range" plus a 7-star ability chart — [Apus Vision](https://apps.apple.com/bb/app/apus-vision/id6504573124); [ABC Google Play snippet](https://play.google.com/store/apps/details?id=com.goforone365.abc&hl=en)
- Wearables instead of a camera: GoodShot (Apple Watch: smash/forehand/backhand/overhead/underhand/clear, swing speed, HR, "Badminton Performance Index"; 4.4 from 33 US ratings; $1.99/month, $4.99/year, $9.99 lifetime), KeepSwinging, YUJI — [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [GoodShot](http://goodshot.app/)

### Inferences
- Camera placement is converging on "tripod behind the baseline, whole court in frame" for match analysis (Bdmntn, GGAB) and "side view" for smash speed (Smashspeed). That makes the two use cases mutually incompatible in one recording.
- GGAB's ≥24 h turnaround, token metering and parallel "manual tagging" suggest a human-in-the-loop or heavy server pipeline. That is an inference; GGAB does not say this.

### Gaps
- None of the vendors publishes per-feature accuracy on amateur footage. goSmash's claim of comparing scores "against pro references" is unquantified.

## Q3. Pricing / monetization, downloads, ratings, review counts

### Takeaway
Monetization is all over the place, from free (Bdmntn) and one-time $2.99 (Rallysis) to $24.99/month (BADPRO+), $28/month (GGAB Pro) and $82.50/month (GGAB Coach). Common patterns are freemium subscriptions, a free first analysis, and credits/tokens/"carats"/"diamonds" for compute-heavy AI. Traction is tiny everywhere: the highest US App Store count found is 33 ratings (GoodShot, a watch app), and the best video app is Smashspeed with 21 ratings (4.8) and 10K+ Android downloads.

### Cited Findings
| App | Price model | Ratings / downloads | Source |
|---|---|---|---|
| Bdmntn | Free, no IAP | 5.0 (1 rating) | [App Store](https://apps.apple.com/us/app/bdmntn/id6748837952) |
| BADPRO+ | Pro+ $24.99/month | not enough ratings | [App Store](https://apps.apple.com/us/app/badproplus/id6746172500) |
| GGAB | Plus $30/year; Pro $28/month or $280/year (30K/400K tokens; ~11.5K tokens per 30 min of rally play); Coach $82.50/month or $990/year | self-reported: 1,487 players' matches, 447,097 shots tagged, 130K+ pro shots, 53K YouTube subs | [getgoodatbadminton.com](https://www.getgoodatbadminton.com/) |
| Smashspeed | Free; Smashspeed+ from $0.99/month on some storefronts (US listing shows no IAP per roundup) | iOS 4.8 (21 US); Android 10K+ | [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [App Store](https://apps.apple.com/app/6748543435) |
| 小球圈 / Spherely | $9.99/month, $59.99/year; diamonds $1.99–$179.99 | 4.2 (13) | [App Store](https://apps.apple.com/us/app/%E5%B0%8F%E7%90%83%E5%9C%88-ai%E6%95%99%E7%BB%83%E4%B8%8E%E8%BF%90%E5%8A%A8%E8%AE%B0%E5%BD%95/id6743446008?l=zh-Hans-CN) |
| Rallysis | Free core; $2.99 / ¥18 one-time unlock (no watermark, 1080p) | none published | [rallysis.asia](https://rallysis.asia/) |
| RallyShot | Pro $7.99 / $49.99 | 5.0 (6 US) | [aitoolsbakery](https://aitoolsbakery.com/?p=20201) |
| RallyCut | $1.99/month, $9.99/year, $19.99 lifetime plus coins | 5.0 (2 US) | [aitoolsbakery](https://aitoolsbakery.com/?p=20201) |
| Velox | Pay-per-use "Carats" | n/a | [Google Play](https://play.google.com/store/apps/details?id=com.velox.rallycut&hl=en_US) |
| Badminton Analyst | 1st free, then €2.99/month | no ratings | [App Store](https://apps.apple.com/app/id6792478568) |
| BadmintonPeak | 1st report free (≤2 min), 10 coach msgs/month free; paid tiers not fetched | n/a | [badmintonpeak.com](https://badmintonpeak.com/en/badminton-game-analysis-app) |
| AI Sports Coach: Form Check | 2 free lifetime analyses; $12.99/month or $62/year | n/a | [ai-sportstrainer.com](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps) |
| PlayStat.ai | tiers $1.99–$179.99; "players never pay to score" | Android 100+; no US ratings | [aitoolsbakery](https://aitoolsbakery.com/?p=20201) |
| GoodShot (Watch) | $1.99/month, $4.99/year, $9.99 lifetime | 4.4 (33 US) | [aitoolsbakery](https://aitoolsbakery.com/?p=20201) |
| Clutch (court cams) | Pro $9.99/month or $79/year; recordings from $1.99; clubs €129–179/court/month | iOS 3.7 (3 US); Android 10K+ | [aitoolsbakery](https://aitoolsbakery.com/?p=20201) |
| T-Bad AI video | Free for members (beta) | n/a | [tbadapp.com](https://tbadapp.com/en/ai-video) |
| ShuttleCoach | Free monthly allowance per AI feature, paid above that | n/a | [App Store](https://apps.apple.com/ch/app/shuttlecoach-badminton-coach/id6772496961?l=en-GB) |

### Inferences
- Willingness to pay is being tested at very different price points with no evidence of scale at any of them. GGAB is the only one with a creator-led distribution moat (YouTube audience), which suggests distribution, not model quality, is currently the main differentiator.
- Credit/token pricing (GGAB tokens, Velox carats, 小球圈 diamonds, RallyCut coins) indicates real per-video GPU/LLM cost for cloud apps. On-device apps can afford free or one-time pricing.

### Gaps
- No revenue, MAU or download data from Sensor Tower/AppMagic was accessible. Android install counts for most apps are unknown.

## Q4. Recurring user complaints (accuracy, camera placement, battery, doubles, processing speed, paywalls)

### Takeaway
Public review volume is too thin for a statistically meaningful complaint analysis (most apps have 0–20 reviews). The weaknesses that do surface come mostly from developers' own disclaimers and third-party reviewers: inaccurate rally and shot detection on amateur footage, strict camera framing, battery and storage drain for on-device apps, slow queues for cloud apps, unvalidated doubles, privacy/AI-training defaults, and LLM-ish generic coaching.

### Cited Findings
- Accuracy (rally recognition): a 小球圈 reviewer says rally recognition "needs improvement"; the dev replied that "AI accuracy varies by scene" — [App Store reviews](https://apps.apple.com/us/app/%E5%B0%8F%E7%90%83%E5%9C%88-ai%E6%95%99%E7%BB%83%E4%B8%8E%E8%BF%90%E5%8A%A8%E8%AE%B0%E5%BD%95/id6743446008?l=zh-Hans-CN)
- Generic "LLM coaching": a 小球圈 reviewer says the coach "seems LLM-based", is confusing for beginners, and they would rather use ChatGPT — [App Store reviews](https://apps.apple.com/us/app/%E5%B0%8F%E7%90%83%E5%9C%88-ai%E6%95%99%E7%BB%83%E4%B8%8E%E8%BF%90%E5%8A%A8%E8%AE%B0%E5%BD%95/id6743446008?l=zh-Hans-CN); Badminton Analyst's analysis "is written, not measured" — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Accuracy (shots): Bdmntn says footwork may be counted as a shot and some shots missed; it shows "about N shots"; shot types were removed — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952). RallyShot: "AI suggestions may need correction" — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Camera placement: Bdmntn requires behind-baseline, full court in frame, and won't split videos without a detected court. GGAB requires landscape 720p/1080p, one continuous take, all players in frame. 一拍 warns that angle, occlusion and clarity affect results. The Form Check app needs clean framing of one athlete — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952); [GGAB](https://www.getgoodatbadminton.com/); [一拍](https://apps.apple.com/us/app/%E4%B8%80%E6%8B%8D-ai%E7%BE%BD%E6%AF%9B%E7%90%83%E6%95%99%E7%BB%83/id6808562857?l=zh-Hans-CN); [ai-sportstrainer](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps)
- Battery and storage: Bdmntn's app must stay on screen, recording plus analysis "drain battery quickly", and 1 hour takes ~5.5 GB — [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952)
- Slow processing: GGAB turnaround is "at least 24 hours" — [GGAB](https://www.getgoodatbadminton.com/)
- Network dependence: 小球圈 shipped repeated fixes for AI coach and rally detection "under network fluctuations" — [App Store](https://apps.apple.com/us/app/%E5%B0%8F%E7%90%83%E5%9C%88-ai%E6%95%99%E7%BB%83%E4%B8%8E%E8%BF%90%E5%8A%A8%E8%AE%B0%E5%BD%95/id6743446008?l=zh-Hans-CN)
- Doubles: open-source trackers admit doubles "has not been validated across a full doubles match" or measured on labelled doubles footage. Single-camera speed underestimates when the shuttle moves toward or away from the camera — [search summary of GitHub projects incl. Badminton-Tracker, ShuttleSense](https://github.com/m11ahmed/Badminton-Tracker)
- Privacy / data-use: Smashspeed videos may be stored in the cloud, used for training, and released in public datasets after face blurring; the leaderboard is public. RallyShot and PlayStat have AI-training sharing on by default. Clutch recordings may include minors — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Language and localisation: Bdmntn is Traditional Chinese only; RallyCut is partly Chinese; GoodShot's in-app policy is in Chinese — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Paywalls: the Form Check free tier is only 2 lifetime analyses; BADPRO+ is $24.99/month with no ratings — [ai-sportstrainer](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps); [BADPRO+](https://apps.apple.com/us/app/badproplus/id6746172500)
- Sensor-app abandonment complaints (Coollang/Zepp-type): "app doesn't get support", no Android app — [search summary of App Store/retailer reviews](https://apps.apple.com/us/app/id1543716889)

### Inferences
- The positive-only ratings (5.0 from 1–6 ratings) are likely friends and early adopters, not market validation.
- The main pain cluster for a buyer: "I have to film perfectly, wait or drain my phone, and then the stats are approximate and the advice is generic."

### Gaps
- No Reddit/YouTube review evidence could be gathered (Reddit blocked; no YouTube reviews surfaced). Complaint frequencies cannot be quantified.

## Q5. Sensor-based products (Zepp, Coollang, Xiaomi/Yonex/Victor smart sensors) and what happened to them

### Takeaway
The 2014–2019 racket-sensor wave (Zepp, Coollang, Usense, Actofit, prefeo, Koospur) has largely faded. Products are out of stock, apps are stale (Coollang's last update was January 2023), and Zepp's sports-sensor line shut servers after an acquisition and a patent loss. The new attempt is brand-integrated: Victor "Intelligence", a handle-cap chip still in testing as of April 2026. Wrist-based tracking (Apple Watch apps like GoodShot) has partly replaced clip-on sensors.

### Cited Findings
- Coollang (Shenzhen) badminton sensor app "Smart Racket" last updated January 2023 — [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [App Store Smart Racket](https://apps.apple.com/us/app/id1543716889)
- Coollang Xiaoyu 2 is out of stock at a retailer; Usense is unavailable on Amazon.fr (not marked discontinued); Koospur 3.0 is out of stock; HEAD Sensor racquet is "discontinued" at Canadian Tire stores (store-level only) — [GEECR](https://geecr.com/product/coollang-xiaoyu-2-smart-badminton-sensor); [Amazon.fr](https://www.amazon.fr/d%C3%A9tecteur-badminton-Performance-lentra%C3%AEnement-Analyseur/dp/B0782YWNM8); [Unatech](https://www.unatechsports.com/en/product/smart-badminton-sensor-koospur/); [Canadian Tire](https://www.canadiantire.ca/en/pdp/head-sensor-aluminum-graphite-badminton-racquet-racket-blue-1840457p.html)
- Zepp: Golf app servers "shut down after the company was acquired"; the baseball/softball sensor was pulled from the US after the Blast Motion patent dispute; a Zepp Tennis user says "sensor app is not working anymore". Zepp had planned integrated sensors in badminton rackets — [Apple Discussions](https://discussions.apple.com/thread/255060610); [Wareable](https://www.wareable.com/zepp/zepp-baseball-softball-sensor-us-5592); [App Store Zepp Tennis](https://apps.apple.com/us/app/zepp-tennis/id1248208481); [Engadget tag](https://www.engadget.com/tag/SwingTracking)
- Other legacy sensor apps still listed: Actofit Badminton, prefeo Smart Badminton, 智能羽球-Smart Badminton, "Intelligent badminton" — [App Store Actofit](https://apps.apple.com/us/app/id1318647277); [prefeo](https://apps.apple.com/us/app/id1247798480); [智能羽球](https://apps.apple.com/us/app/id993160759)
- Victor "Intelligence": a chip in the handle end cap, pairs with a phone, tracks smash power, shot distribution (smash/drop/clear) and performance over a match and across sessions. Shown at a Victor event in China; still testing; no price or date (the writer speculates $400–500) — [Breath Badminton, 2026-04-09](https://breathbadminton.com/smart-badminton-racket-victor-intelligence-new/)
- Taiwanese sports-centre app (新莊國民運動中心) pairs rackets for swing/smash speed stats — [Google Play](https://play.google.com/store/apps/details?id=com.ai4dt.smart_badminton&hl=en_US)
- Wrist trackers: GoodShot (Apple Watch), KeepSwinging (last updated July 2025), YUJI; Garmin Connect IQ "Badminton" app — [aitoolsbakery](https://aitoolsbakery.com/?p=20201); [Garmin](https://apps.garmin.com/en-US/apps/b6a9e625-21fa-424b-b2d0-7c011d3cefcd?tab=reviews&displayCurrentVersion=true)
- A UVA thesis studies the "Flying Birdies" racket sensor from a surveillance/privacy angle — [UVA](https://libraetd.lib.virginia.edu/public_view/oid-d7ovdvfp0efrfq5tbf3g)
- Research only: Lyuliang University flexible wearable recognising 7 strokes — [Interesting Engineering](https://interestingengineering.com/innovation/wearable-sensor-to-provide-real-time-feedback-athletes)

### Inferences
- Sensors measure the arm/racket, not the shuttle or court, so they cannot provide placement, rally or tactical data. That limitation, plus hardware cost and app abandonment, explains why the 2025–26 wave moved to camera-only.

### Gaps
- No official source was found for the status of a Zepp badminton sensor specifically. Treat the existence and fate of a Zepp badminton product as unverified.
- No Yonex or Li-Ning smart sensor product could be confirmed. A Yonex "embedded sensors" claim appears only on a low-quality buying-guide page and was not used.
- Xiaomi-ecosystem badminton sensors (e.g., Shunwo/顺势) were not found in this search pass.

## Q6. Gaps: what nobody does well (plus research foundations)

### Takeaway
Six things remain undone in consumer apps. Reliable shot-type classification from one amateur phone angle (Bdmntn retreated from it). Validated doubles analytics. Shuttle tracking plus smash speed from the same behind-baseline match recording. Fast turnaround without draining the phone. Coaching tied to measured data rather than generic LLM text. Transparent accuracy numbers. The underlying research (TrackNet V1–V5, MonoTrack, ShuttleSet, a 2026 doubles dataset) exists, but it is trained mostly on elevated broadcast footage, not amateur tripod video.

### Cited Findings
- Bdmntn v2 dropped shot types and shuttle trajectories for amateur footage — [App Store](https://apps.apple.com/us/app/bdmntn/id6748837952)
- No independent accuracy checks exist for any app in the 2026 roundup; claims like "99%" (BADPRO+) and "95%+ vs radar" (Smashspeed) are vendor-only. The Smashspeed privacy policy itself calls results "estimates, not certified measurements" — [aitoolsbakery](https://aitoolsbakery.com/?p=20201)
- Open-source pretrained shuttle trackers learned from elevated behind-court broadcast footage. Single-camera speed is a 2D court-plane approximation — [search summary of GitHub ShuttleSense / Badminton-Tracker](https://github.com/Mist10148/ShuttleSense)
- Research stack: TrackNet (2019), TrackNetV3 (2023), TrackNetV4 (2024, motion attention), TrackNetV5 (2025), MonoTrack (2022, 3D arcs from single broadcast camera), WASB-SBDT (2023); datasets CoachAI (2019), ShuttleSet (2023, singles), ShuttleSet22, F3Set (ICLR 2025), DShuttleNet doubles dataset (2026) — [GitHub registry](https://github.com/Spherely/awesome-badminton-ai); [TrackNet arXiv](https://arxiv.org/abs/1907.03698); [ShuttleSet arXiv](https://arxiv.org/abs/2306.04948); [MonoTrack arXiv](https://arxiv.org/abs/2204.01899)
- Even a premium form-check app lacks telestration and side-by-side overlays, while classic coach tools (OnForm, Dartfish, SlowMo) lack automated AI critique. No single product has both — [ai-sportstrainer](https://ai-sportstrainer.com/en/columns/best-badminton-video-analysis-apps)
- GGAB needs ≥24 h; Bdmntn on-device drains the battery and uses 5.5 GB/hour — [GGAB](https://www.getgoodatbadminton.com/); [Bdmntn](https://apps.apple.com/us/app/bdmntn/id6748837952)

### Inferences (gaps / white space)
1. **Doubles-first analytics** (rotation, formation, partner coverage, who-should-have-taken-it). Badminton recreational play is mostly doubles, yet only Rallysis (heatmaps) and GGAB (cloud, slow) touch it, and a doubles research dataset appeared only in 2026.
2. **Validated shot classification on amateur tripod footage** with published accuracy. Bdmntn's retreat shows the gap is real.
3. **One recording → everything.** Today rally cut, smash speed (side view), form (close single-player clip) and match stats (behind baseline) each require a different setup and often a different app.
4. **Hybrid on-device + cloud pipeline** to avoid both the 24 h queue and the 5.5 GB/hour battery drain.
5. **Grounded coaching**: LLM advice anchored to measured events (shot, position, timing) rather than generic text. Users already spot the "it's just ChatGPT" pattern.
6. **Trust layer**: privacy-safe defaults (several apps opt users into AI training by default) and honest accuracy reporting.
7. **Global brand**: every player is local (TW/CN/JP/FR/IN/TH/CA). Big racket brands (Yonex, Li-Ning, Victor) have no camera-AI app; Victor is only experimenting with a handle sensor.

### Gaps
- No market-size or user-survey data for willingness to pay in badminton video analysis was found in this pass.
- Club or federation adoption of phone-based tools (versus Hawk-Eye/PlaySight/Clutch) was not quantified.
