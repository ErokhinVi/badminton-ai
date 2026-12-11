# Computer vision for badminton (and racket sports): technical state of the art, late 2026

Scope: what is solved, what is hard, what is open for phone-based and multi-camera setups. Sources are mostly 2023–2026 arXiv / workshop papers, GitHub repos, and app-store listings. App-store and LinkedIn claims are vendor claims and have not been verified.

## 1. Shuttle tracking (TrackNet family and alternatives)

### Takeaway
2D shuttle detection on fixed broadcast-style video is close to solved: TrackNetV3 (MIT license) and its successors report F1 around 98–98.6% on the standard Shuttlecock Trajectory Dataset. The remaining hard parts are amateur and phone footage, occlusion, the shuttle leaving the frame, and running on device. Published accuracy numbers come almost entirely from broadcast-view benchmarks.

### Cited Findings
- TrackNet (2019) is the original heatmap-based network for "high-speed and tiny objects" in broadcast and consumer video — [TrackNet arXiv 1907.03698](https://arxiv.org/pdf/1907.03698)
- TrackNetV3 (NYCU, ACM MM Asia 2023) adds a trajectory-rectification "InpaintNet". It raises accuracy from 87.72% to 97.51% against prior methods — [TrackNetV3 paper](https://people.cs.nycu.edu.tw/~yushuen/data/TrackNetV3.pdf)
- TrackNetV3 repo README: 97.51% accuracy, 97.79% precision, 99.33% recall, 98.56% F1 on the Shuttlecock Trajectory Dataset test split. 25.11 FPS vs TrackNetV2 27.70 FPS and YOLOv7 34.77 FPS, with hardware unspecified. YOLOv7 accuracy is given as 57.82% in the README but 53.47% in the paper text, so the two sources disagree. — [GitHub qaz812345/TrackNetV3](https://github.com/qaz812345/TrackNetV3); [search summary of paper](https://people.cs.nycu.edu.tw/~yushuen/data/TrackNetV3.pdf)
- TrackNetV3 repo: MIT license covering code and pretrained checkpoints (TrackNet_best.pt, InpaintNet_best.pt on Google Drive), commercial use allowed. Sequence length is 8 frames for the tracker and 16 for InpaintNet. About 344 stars and 89 forks. ONNX and mobile export are not mentioned. — [GitHub qaz812345/TrackNetV3](https://github.com/qaz812345/TrackNetV3)
- TrackNetV4 (Raj, Wang, Gedeon; ICASSP 2025): a plug-and-play "motion attention map" built from frame differencing plus a motion prompt layer. It improves both TrackNetV2 and V3 on tennis and shuttlecock datasets. — [arXiv 2409.14543](https://arxiv.org/abs/2409.14543v1); [project page](https://tracknetv4.github.io)
- Two different papers use the name "TrackNetV5":
  - (a) Tang, Chen, Jiang, arXiv 2512.02789 (v4 dated Jan 2026): a motion-direction-decoupling residual plus a Transformer refinement head. Reports F1 0.9859 and accuracy 0.9733 on the TrackNetV2 dataset.
  - (b) NYCU (Chang, Wang, Huang): multi-scale R(2+1)D plus a gated motion prompt. Its lite variant reports F1 98.06 with 2.58M parameters.

  — [arXiv 2512.02789](https://arxiv.org/abs/2512.02789v2); [NYCU TrackNetV5 PDF](https://people.cs.nycu.edu.tw/~yushuen/data/TracknetV5_26.pdf)
- WASB-SBDT (NTT, BMVC 2023): a cross-sport ball detection and tracking baseline that uses high-resolution features, position-aware training, and temporal-consistent inference. It was compared with 6 SOTA methods on 5 datasets from different sports. Code is at nttcom/WASB-SBDT. I did not verify its license. — [GitHub nttcom/WASB-SBDT](https://github.com/nttcom/WASB-SBDT); [arXiv 2311.05237](https://arxiv.org/pdf/2311.05237)
- RacketVision (AAAI 2026 oral) covers table tennis, tennis, and badminton, with ball positions plus articulated racket-pose annotations. Tasks are ball tracking, racket pose, and trajectory forecasting. Naively concatenating racket features hurt performance, and cross-attention was needed. The license is not stated on the abstract page; the repo is OrcustD/RacketVision. — [arXiv 2511.17045](https://arxiv.org/abs/2511.17045)
- CoachAI/AICUP 2023 Track 1 winning team (NTNU): YOLOv7 for players, court, and net, plus TrackNet with an asymmetric U-Net for the shuttle, F1 0.9426 vs 0.9387 at 640×640. The team self-reports an overall challenge score of 0.78/1.0 and names small-object shuttle detection as the hard part. — [arXiv 2308.12645](https://arxiv.org/pdf/2308.12645)
- YO-CSA-T (Jan 2025): a real-time badminton tracking system built on YOLO with contextual and spatial attention, using a simplified stereo setup for 3D — [arXiv 2501.06472](https://arxiv.org/pdf/2501.06472)
- A March 2026 egocentric shuttlecock detection dataset: 20,510 semi-auto-annotated frames from 11 backgrounds, aimed at moving robot cameras, with a fine-tuned YOLO for static and moving cameras — [arXiv 2603.06691](https://arxiv.org/abs/2603.06691)

### Inferences
- The TrackNet line is saturating on the standard benchmark (F1 about 98–98.6%). Further gains on that benchmark are not a differentiator. The edge lies in robustness on amateur phone footage: low angles, handheld or tilted framing, mixed lighting, 30 fps motion blur, and cluttered sports-hall backgrounds. No public benchmark measures these conditions well.
- TrackNetV3's MIT license makes it the most commercially usable strong baseline. YOLO-based shuttle detectors trained with Ultralytics inherit AGPL-3.0 (see section 8).
- A 2.58M-parameter lite model (NYCU V5) suggests mobile-class models are within reach. I found no published on-phone FPS for any TrackNet variant.

### Gaps
- No published on-device FPS or latency for TrackNetV3/V4/V5 on iPhone or Android NPUs.
- No public benchmark specifically for amateur or club phone footage of shuttle tracking. The Shuttlecock Trajectory Dataset has an "Amateur" split, but I could not find its per-split accuracy.
- The NYCU TrackNetV5 PDF did not load (HTTP 502), so its venue and code release are unverified.

## 2. Shot classification, hit detection, rally segmentation, pose, court detection, doubles

### Takeaway
On singles broadcast footage, stroke-type classification from pose plus shuttle trajectory is mature (BST, CVSports 2026). Hit-frame detection and rally segmentation are workable. Court keypoints or homography are solved enough with YOLO or keypoint-regression models.

Doubles is the clear weak spot. There is no public doubles stroke dataset, and a 2025 paper saw shot-detection accuracy fall from about 0.86 (singles) to 0.67 (doubles) when transferring models trained on singles.

### Cited Findings
- BST (Badminton Stroke-type Transformer, accepted at CVPRW 2026, 12th CVsports): pose, shuttle trajectory, and court-line detection feed a transformer. It outperforms the previous SOTA on ShuttleSet, BadmintonDB, and TenniSet. Code is at Va6lue/BST-Badminton-Stroke-type-Transformer (license not checked). — [arXiv 2502.21085](https://arxiv.org/abs/2502.21085); [code reference](https://arxiv.org/html/2502.21085v2)
- MonoTrack (CVPRW 2022): court detection, player pose, and per-frame shuttle positions feed a recurrent network that segments rallies into shots and reconstructs 3D trajectories. Uses 77k annotated frames from 26 singles matches, broadcast view. — [CVPRW 2022 paper](https://openaccess.thecvf.com/content/CVPR2022W/CVSports/papers/Liu_MonoTrack_Shuttle_Trajectory_Reconstruction_From_Monocular_Badminton_Video_CVPRW_2022_paper.pdf)
- Hit-frame detection (2023): a Court R-CNN outputs 6 singles-court keypoints, which are used to filter on-court players — [arXiv 2307.16000](https://arxiv.org/pdf/2307.16000)
- SwingNet-based hit-event detection (MobileNetV2 plus BiLSTM on background-removed frames) for CoachAI Track 1 — [arXiv 2306.10293](https://arxiv.org/pdf/2306.10293); [GitHub tw-yuhsi](https://github.com/tw-yuhsi/a-new-perspective-for-shuttlecock-hitting-event-detection)
- Shot2Tactic-Caption (MMSports '25) detects rally boundaries and shot segments, then captions them with a prompt-guided dual-branch framework — [arXiv 2510.14617](https://arxiv.org/html/2510.14617v1)
- Court and homography in other racket sports:
  - A 2024 tennis work uses classical Hough with shadow removal for amateur footage.
  - A 2025 tennis work uses ResNet50 court keypoints.
  - In basketball, KaliCalib uses keypoint heatmaps plus RANSAC homography.

  — [arXiv 2404.06977](https://arxiv.org/abs/2404.06977); [arXiv 2511.04126](https://arxiv.org/pdf/2511.04126); [KaliCalib](https://ar5iv.arxiv.org/html/2209.07795)
- Doubles (arXiv 2508.13507, Aug 2025) pipeline:
  - YOLOv11x for person detection, plus a second YOLOv11x court-corner model to define the court ROI.
  - BoT-SORT with a velocity-based predictive tracker. A detection that reappears within 200 px of the predicted position keeps its ID; no ID-switch rate is reported.
  - ViT-Pose 17 keypoints and an ST-GCN contrastive encoder with a Transformer for shot vs not-shot.

  Results and data:
  - Shot accuracy is 0.8617 on singles and 0.6686 on doubles (men 0.70, women 0.64).
  - Training used 40 ShuttleSet videos. Doubles validation was only 2 manually annotated matches.
  - Authors' limitations: depends on broadcast angles; no doubles dataset exists.
  - Code is at 100-heon/badminton_double_analysis, license not stated.

  — [arXiv 2508.13507](https://arxiv.org/html/2508.13507v1)
- Earlier doubles work used two cameras plus a ReID module to track players through occlusion — [arXiv 2308.04872](https://arxiv.org/pdf/2308.04872)
- Pose on mobile:
  - RTMPose-s reaches 72.2% COCO AP at 70+ FPS on a Snapdragon 865 (ncnn, 4 threads). RTMPose-m reaches 75.8% AP at 35+ FPS.
  - Qualcomm AI Hub lists RTMPose-Body2d at about 1.1 ms on a Galaxy S25 NPU and MediaPipe Pose at about 0.56 ms on an S24. These are single-inference times, not end-to-end.
  - The RTMPose source is Apache-2.0. Qualcomm's compiled models are under the AI-Hub license.

  — [RTMPose arXiv 2303.07399](https://arxiv.org/abs/2303.07399v2); [Qualcomm RTMPose](https://huggingface.co/qualcomm/RTMPose-Body2d); [Qualcomm MediaPipe Pose](https://huggingface.co/qualcomm/MediaPipe-Pose-Estimation)
- An open integrated pipeline on Hugging Face, "racquet-sports-analyzer", includes court detection, YOLO11n-pose with ByteTrack, an optional ViTPose+ stage, hit detection, and rally segmentation. Its ball tracker is only a classical-CV placeholder and points to TOTNet or WASB as trained alternatives. — [HF Bot-Derpy/racquet-sports-analyzer](https://huggingface.co/Bot-Derpy/racquet-sports-analyzer)

### Inferences
- Solved enough for singles broadcast video: court keypoints, player detection, 2D pose, stroke type over about 10–18 classes, and hit frames.
- Doubles is open on three fronts at once: identity persistence through crossings, attributing who hit the shot among four players, and doubles tactical labels. It is a plausible technical edge because a large share of amateur and club play is doubles.
- Pose is not a bottleneck on modern phones. Real-time RTMPose and MediaPipe Pose (Apache-2.0) are available.

### Gaps
- No published doubles ID-switch metrics or doubles stroke-classification benchmark.
- No badminton-specific court-keypoint paper from 2024–2026 surfaced. Methods are borrowed from tennis and basketball.
- I did not check BST's accuracy numbers in the full text.

## 3. Public datasets

### Takeaway
The data is rich but skewed. Nearly all of it is singles, professional, broadcast-view (BWF YouTube) footage, and most of it lacks explicit commercial licenses. Amateur phone-view, doubles, and 3D ground truth are scarce. That scarcity is both a moat opportunity (proprietary data) and a risk (licensing).

### Cited Findings
- **ShuttleSet** (NYCU CoachAI, KDD 2023):
  - Size: 44 matches (2018–2021), 104 sets, 3,685 rallies, 36,492 strokes, 27 top MS/WS players.
  - Labels: 18 shot types, hit locations, and both players' positions per stroke.

  — [arXiv 2306.04948](https://arxiv.org/abs/2306.04948)
- **ShuttleSet22**: 2022 matches, 35 players, 58 matches, 3,992 rallies, 33,612 strokes. Used in CoachAI Badminton Challenge 2023 (IJCAI) Track 2, stroke forecasting. Data and baselines are in the CoachAI-Projects GitHub (CoachAI-Challenge-IJCAI2023). — [arXiv 2306.15664](https://arxiv.org/html/2306.15664v3)
- **CoachAI Challenge 2023 Track 1**: automatic annotation from video with 11 targets (hit timing, count, location, and more) — [arXiv 2308.12645](https://arxiv.org/pdf/2308.12645)
- **BadmintonDB** (Ban et al.): 9 matches, 811 rallies, 9,671 strokes. Another source reports 7,658 strokes after cleaning. It is limited to Momota vs Ginting, so diversity is low. — [VideoBadminton paper discussing it](https://arxiv.org/html/2403.12385v2)
- **VideoBadminton** (2024): 7,822 clips, 145 minutes of self-recorded footage, 18 action classes, with player-location and shuttle-trajectory annotations — [arXiv 2403.12385](https://arxiv.org/pdf/2403.12385v1.pdf)
- **FineBadminton / FBBench** (ACM MM 2025):
  - Size: 3,215 rallies, 33,325 strokes, 120 singles matches from BWF YouTube.
  - Labels: hit types (11 primary, 20 subtypes), tactics, and per-shot quality scores from 1 to 7.
  - Annotated by MLLM proposals with human review. License not stated.

  — [arXiv 2508.07554](https://arxiv.org/html/2508.07554); [project page](https://finebadminton.github.io/FineBadminton/)
- **Shuttlecock Trajectory Dataset** (TrackNetV2/V3): Professional and Amateur splits with per-frame Visibility, X, Y — [GitHub TrackNetV3](https://github.com/qaz812345/TrackNetV3)
- **MultiSenseBadminton**: 25 participants, forehand clear and backhand drive, skill-level labels, and feedback from 3 coaches. This is the closest to coaching-feedback data. Found only via a secondary mention. — [ERA 2026 paper citing it](https://www.aimspress.com/aimspress-data/era/2026/10/PDF/era-34-10-333.pdf)
- **RacketVision** (AAAI 2026): multi-sport ball plus racket pose — [arXiv 2511.17045](https://arxiv.org/abs/2511.17045)

### Inferences
- Because the BWF-YouTube-derived datasets come from broadcast footage, models trained on them inherit both a broadcast-view bias and unclear rights for commercial use. A product needs its own amateur, phone-angle, doubles data, which could become a defensible asset.

### Gaps
- Exact licenses for ShuttleSet, ShuttleSet22, VideoBadminton, FineBadminton, and RacketVision were not verified on their repos.
- I found no public multi-view or 3D-ground-truth badminton dataset.
- I found no CoachAI challenge editions after 2023.

## 4. 3D reconstruction (single phone vs multi-view) and smash speed

### Takeaway
Monocular 3D shuttle reconstruction is still essentially at MonoTrack (2022), which uses physics plus optimization from broadcast view. No strong 2025–2026 follow-up turned up. Phone apps estimate smash speed from 2D kinematics with scaling, and none publish accuracy validation. Robust single-phone 3D, with honest error bars on speed and landing point, is an open problem and a potential edge.

### Cited Findings
- MonoTrack: end-to-end 3D trajectory from monocular video using court, pose, and 2D shuttle, plus nonlinear optimization. Evaluated on real and synthetic trajectories. The authors note that recovering 3D from monocular video is difficult. — [MonoTrack](https://ar5iv.arxiv.org/html/2204.01899)
- Smash-speed estimation on mobile (arXiv 2509.05334, Sep 2025): YOLOv5 shuttle detection, a Kalman filter, and "kinematic speed estimation with spatiotemporal scaling" in an app. No FPS or accuracy reported. Lists 3D reconstruction (MonoTrack-style) as future work. — [arXiv 2509.05334](https://arxiv.org/abs/2509.05334); [HTML](https://arxiv.org/html/2509.05334v1)
- The Smashspeed iOS app estimates smash speed and angle from a side-view clip, with automatic shuttle detection. This is a vendor claim. — [App Store](https://apps.apple.com/app/6748543435)
- Physics-guided 3D tracking of fast small objects uses RGB-D and racquetball, with up to 70% lower ADE than Kalman baselines — [arXiv 2510.20126](https://arxiv.org/abs/2510.20126)
- Multi-camera without tight sync: factor-graph 3D tennis-ball localization from asynchronous cameras, which also estimates spin. It notes that standard triangulation needs tightly synced pairs. — [arXiv 2401.17185](https://arxiv.org/pdf/2401.17185)
- In table tennis, TT3D reconstructs 3D ball trajectories from monocular video using ball physics anchored on the table bounce. This is a methodological parallel. — [arXiv 2504.10035](https://arxiv.org/pdf/2504.10035)
- At BWF level, Hawk-Eye Instant Review has been used since 2014 with ultra-slow-motion cameras aimed down the lines. I found no published camera count for badminton. — [BWF 2014](https://bwfbadminton.com/news-single/2014/04/04/hawk-eye-to-determine-in-or-out); [BWF IRS document](https://badminton.dk/wp-content/uploads/2024/03/Section-4.1.8-Instant-Review-System-11-November-2023-V2.0.pdf)

### Inferences
- Shuttle flight physics makes monocular 3D harder than in tennis or table tennis. The shuttle has strong, speed-dependent drag and an abrupt deceleration, and there is no bounce to anchor the trajectory. On the other hand, the drag model is well-characterized, which constrains the solution. A physics-constrained monocular fit with known court geometry is feasible but unvalidated in public work.
- Smash speed from a single phone at 30–60 fps is error-prone. Smashes peak in the first frames after contact, where blur is highest. Any speed number without published validation (radar or multi-cam ground truth) is a weak claim, so an honest, validated speed feature could differentiate.

### Gaps
- No 2025–2026 monocular badminton 3D paper surfaced.
- No accuracy validation found for any phone smash-speed app.
- No published BWF Hawk-Eye camera count.

## 5. On-device inference (CoreML/TFLite), battery/thermal, cloud cost

### Takeaway
On-device is feasible for pose and a lightweight shuttle model. At least one iPhone badminton app claims full on-device Core ML/ANE processing, and SwingVision (tennis) shows a commercial precedent. TrackNet-class inference throughput on phones, and battery and thermal behaviour, are undocumented. Cloud processing is cheap per hour of video at current GPU prices; the estimate is in Inferences below.

### Cited Findings
- SwingVision's developer says the app is "basically not possible without Neural Engine". The models had to be very lean because 1080p60 means about 2 MP processed 60 times per second. Models are trained on desktop and converted to Core ML. The app requires an A12 or later. — [Apple developer: Behind the Design](https://developer.apple.com/news/?id=0pg4dthn); [Apple Newsroom](https://apple.com/newsroom/2022/05/swupnil-sahai-and-his-co-founder-serve-an-ace-with-ai-powered-swingvision); [App Store](https://apps.apple.com/us/app/swingvision-tennis-pickleball/id989461317)
- The "Badminton Analyzer" iPhone app claims on-device Core ML/ANE processing with a 17-point skeleton per player, shuttle trajectory, and stroke labels, with no account or upload. This is a vendor claim. — [Product Hunt](https://www.producthunt.com/products/badminton-analyzer)
- RTMPose-s runs at 70+ FPS on a Snapdragon 865 CPU (ncnn). NPU latencies are about 1 ms on 2025–2026 Snapdragons. — [RTMPose](https://arxiv.org/abs/2303.07399v2); [Qualcomm AI Hub](https://aihub.qualcomm.com/mobile/models/rtmpose_body2d)
- TrackNetV3 runs at 25.11 FPS on unspecified hardware, likely a desktop GPU — [GitHub TrackNetV3](https://github.com/qaz812345/TrackNetV3)
- NVIDIA L4 cloud price: median about $0.80/GPU-hour across 22 providers (Nov 2026). The cheapest is about $0.30–0.44/hr. — [GetDeploying L4](https://getdeploying.com/gpus/nvidia-l4); [AmCompute L4 Oct 2026](https://www.amcompute.com/gpu-cloud-prices/l4)

### Inferences
- Rough cloud cost: one hour of 30 fps video is 108k frames. The full pipeline (shuttle tracker, pose for 2–4 players, court once) at about 50–100 FPS on an L4-class GPU would take about 20–40 GPU-minutes. At $0.40–0.80/hr that is roughly $0.15–0.55 per hour of video, before storage and egress. This is my estimate, not a sourced figure; the TrackNetV3 25 FPS figure on unknown hardware suggests the upper end without optimization (TensorRT, batching).
- Multimodal LLM calls on top of the pipeline can cost more than the CV itself; see section 6.
- Hybrid is the pragmatic architecture:
  - On device: real-time pose and lite shuttle, for instant feedback.
  - Cloud: heavy tracker, 3D fit, and LLM, for match reports.
- The temporal multi-frame input (8 frames for TrackNetV3) multiplies memory bandwidth on phones. Thermal throttling over a 60-minute session is the likely practical limit, but this is unverified.

### Gaps
- No measured battery drain, thermal behaviour, or sustained FPS for any badminton or tennis CV app on iPhone or Android.
- No CoreML/TFLite ports of TrackNetV3/V4/V5 found.
- No SwingVision statement on its on-device vs cloud split.

## 6. Multimodal LLMs / VLMs for coaching feedback

### Takeaway
Off-the-shelf frontier VLMs are poor at fine-grained badminton video understanding. On FBBench (ACM MM 2025), Gemini 2.5 Pro scored about 36% and GPT-4.1 about 31% on multiple choice. Fine-tuned 7B open models reached about 40–42%.

The viable pattern is a structured CV pipeline (tracks, pose, strokes, events) feeding an LLM that writes the coaching text. Research is shifting there (skeleton-to-LLM feedback, RAG for cricket coaching). Raw-video-to-VLM coaching is not reliable yet.

### Cited Findings
- FBBench: 2,563 QA pairs over Count, Action, Position, and Cognition. MC accuracy, baseline → with the paper's techniques:

  | Model | Baseline | With techniques |
  |---|---|---|
  | Gemini 2.5 Pro | 36.14% | 38.62% (hit-centric keyframes) |
  | Doubao 1.5 Pro | 33.61% | — |
  | GPT-4.1 | 30.79% | — |
  | Qwen2.5VL-7B | 23.08% | 42.06% (fine-tuned) |
  | VideoLLaMA3-7B | 14.88% | 39.54% (fine-tuned) |

  Hardest tasks were hit counting, action classification, and reasoning. — [arXiv 2508.07554](https://arxiv.org/html/2508.07554)
- A 2026 stroke-quality framework chains stroke segmentation, skeletal analysis, graph-based action recognition, quality assessment, and natural-language feedback — [ERA 2026](https://www.aimspress.com/aimspress-data/era/2026/10/PDF/era-34-10-333.pdf)
- Shot2Tactic-Caption (MMSports '25) does multi-scale captioning of shots and tactics — [arXiv 2510.14617](https://arxiv.org/html/2510.14617v1)
- DoublesEval (2026 preprint) evaluates VLM multi-agent tactical reasoning on pro doubles badminton — [alphaXiv 2608.24439](https://www.alphaxiv.org/abs/2608.24439.md)
- X-AQA (2026) applies MLLMs to unified action quality assessment — [arXiv 2611.28548](https://arxiv.org/pdf/2611.28548)
- In tennis, LLM-generated action instruction appeared at an ICCV 2025 workshop — [ICCVW 2025](https://openaccess.thecvf.com/content/ICCV2025W/AMFG/papers/Wang_Generating_Tennis_Action_Instruction_Based_on_a_Large_Language_Model_ICCVW_2025_paper.pdf)
- CricRAG applies retrieval-augmented VLMs to cricket coaching and notes that VLM feedback is often "too critical and impractically ambitious" for developing players — [arXiv 2609.26056](https://arxiv.org/pdf/2609.26056)
- Products: the "Badminton Analyst" iOS app (© 2026) is built around natural-language requests about footwork and positioning. Its implementation details are unknown. — [App Store](https://apps.apple.com/app/id6792478568)

### Inferences
- The edge is not "we use GPT/Gemini". It is grounding the LLM in reliable structured events (stroke type, shuttle landing, player positions, pose angles) plus a coaching knowledge base (RAG). Hallucinated counts and misread shots are the known failure mode of raw VLMs.
- Fine-tuning small open VLMs on domain data beat frontier models on FBBench, so proprietary labeled amateur data compounds here as well.

### Gaps
- No public benchmark of coaching-feedback quality for amateur players, as judged by coaches, for badminton.
- I could not confirm the MultiSenseBadminton paper directly.

## 7. Low-cost multi-camera setups (Raspberry Pi, IP cameras, Jetson)

### Takeaway
Pro systems (Hawk-Eye) use synchronized high-speed camera rigs. Low-cost multi-camera work exists mostly in tennis and padel:
- commodity cameras with software or feature-based sync
- asynchronous factor-graph fusion
- patents for net-post camera pairs with hardware sync

I found no published badminton-specific Raspberry Pi or Jetson court system. Software sync of cheap cameras plus 3D shuttle triangulation is open engineering territory.

### Cited Findings
- Factor-graph asynchronous multi-camera 3D ball localization (tennis) avoids the need for tightly synchronized cameras and estimates spin — [arXiv 2401.17185](https://arxiv.org/pdf/2401.17185)
- An Imperial College low-cost tennis system ran detection on four commodity cameras in parallel and fused the results into 3D — [MathSport 2015](https://www.doc.ic.ac.uk/~wjk/publications/vinyes-barnett-costa-garcia-ingram-neale-knottenbelt-mathsport-2015.pdf)
- NITK: low-cost IP cameras aligned by feature-based video sync against an overhead reference camera, then 3D triangulation — [NITK report](https://idr.l1.nitk.ac.in/jspui/bitstream/123456789/7456/1/7456.pdf)
- Patents:
  - Maiden AI: low-cost 3D ball tracking without fibre-synced high-speed rigs — [US 12154284](https://patents.justia.com/patent/12154284)
  - Camera pairs in net-post housings with hardware sync, for in/out calls in racket sports — [US 12518532](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12518532)
- Badminton:
  - A two-camera player tracker with ReID through occlusion — [arXiv 2308.04872](https://arxiv.org/pdf/2308.04872)
  - YO-CSA-T, simplified stereo for 3D shuttle tracking — [arXiv 2501.06472](https://arxiv.org/pdf/2501.06472)
  - Doubles control-area estimation from top- and back-view drone video — [arXiv 2305.04247](https://arxiv.org/pdf/2305.04247)
- Padel: a commercial single-camera tool uses fine-tuned TrackNetV3, homography, and audio plus vision for hit detection, with 91% hitter-ID accuracy self-reported on LinkedIn (not peer-reviewed) — [LinkedIn](https://tr.linkedin.com/in/sudecetin)

### Inferences
- For a club-court product, 2–4 fixed cameras (IP or Pi HQ, 60–120 fps) on an edge box should work. Audio-assisted hit detection, plus a factor-graph or physics-constrained fusion that tolerates loose sync, avoids expensive genlock. This is an engineering judgement based on the tennis work above.
- Audio (the hit "pop") is a cheap, strong signal for hit timing and sync, and is underused in the badminton literature.
- The patent landscape (net-post camera pairs, low-cost 3D tracking) needs freedom-to-operate review before a hardware product ships.

### Gaps
- No published Jetson or Raspberry Pi badminton deployments, and no measured sync error or cost for them.
- No published badminton multi-view stitching or calibration toolchain.

## 8. Open-source repos to build on (licenses, maturity)

### Takeaway
There is a usable open stack, but licenses are a trap. TrackNetV3 (MIT) and RTMPose/MMPose (Apache-2.0) are commercial-friendly. Anything trained with Ultralytics YOLO (v5/v8/v11) is AGPL-3.0 unless you buy a licence. Most research repos (BST, doubles analysis, FineBadminton, RacketVision, WASB) lack clear licences or were not verified, so treat them as reference implementations until checked.

### Cited Findings
- **TrackNetV3** (qaz812345): MIT, code and weights, about 344 stars, pretrained checkpoints — [GitHub](https://github.com/qaz812345/TrackNetV3)
- **TrackNetV4**: project page with code links. License not verified. — [tracknetv4.github.io](https://tracknetv4.github.io)
- **TrackNetV5** (2512.02789): code status not verified — [arXiv](https://arxiv.org/abs/2512.02789v2)
- **WASB-SBDT** (NTT): pretrained models and evaluation code. License not verified. — [GitHub](https://github.com/nttcom/WASB-SBDT)
- **RTMPose**: source is Apache-2.0 — [Qualcomm model card](https://huggingface.co/qualcomm/RTMPose-Body2d)
- **Ultralytics YOLO**: AGPL-3.0 covers the training code and every model trained with it, including on your own data. A commercial or closed product needs an Enterprise License. Roboflow is an authorized relicensor. — [Ultralytics licensing](https://www.ultralytics.com/license); [Roboflow](https://roboflow.com/ultralytics)
- **BST** stroke classifier — [GitHub reference in arXiv 2502.21085v2](https://arxiv.org/html/2502.21085v2)
- **Doubles analysis** (100-heon/badminton_double_analysis): code and weights, license not stated — [arXiv 2508.13507](https://arxiv.org/html/2508.13507v1)
- **CoachAI-Projects** (NYCU): ShuttleSet, ShuttleSet22, and challenge baselines — [arXiv 2306.15664](https://arxiv.org/html/2306.15664v3)
- **Hit detection** (SwingNet approach) — [GitHub tw-yuhsi](https://github.com/tw-yuhsi/a-new-perspective-for-shuttlecock-hitting-event-detection)
- **racquet-sports-analyzer** (Hugging Face): an integrated but early-stage pipeline with a placeholder ball tracker — [HF](https://huggingface.co/Bot-Derpy/racquet-sports-analyzer)
- **Competing apps** (vendor claims, unverified):
  - Badminton Analyzer (on-device Core ML) — [Product Hunt](https://www.producthunt.com/products/badminton-analyzer)
  - Smashspeed — [App Store](https://apps.apple.com/app/6748543435)
  - Bdmntn (claims up to 4 players tracked)
  - BadProPlus — [App Store](https://apps.apple.com/us/app/badproplus/id6746172500)
  - Badminton Analytics — [App Store](https://apps.apple.com/us/app/id6746388976)
  - MatchMotion (2026), research: 3 YOLOv8 detectors for players, shuttle, and court — [AIRCC CSIT 2026](https://aircconline.com/csit/abstract/v16n08/csit160813.html)

### Inferences
- A commercial-safe baseline: TrackNetV3 (MIT) or a self-trained successor for the shuttle, RTMPose or MediaPipe (Apache-2.0) for pose, and a self-trained court-keypoint model on a non-Ultralytics detector (RTMDet, or YOLOX under Apache-2.0). This avoids AGPL. The YOLOX and RTMDet licenses are from my general knowledge and were not verified in this research.
- Several small indie iOS badminton apps appeared in 2025–2026, so basic 2D tracking, pose, and stroke labels are becoming commodity. Differentiation must come from the open items:
  - doubles
  - amateur-footage robustness
  - validated 3D and speed
  - grounded LLM coaching
  - cheap multi-camera for clubs

### Gaps
- Licenses for TrackNetV4/V5, WASB, BST, RacketVision, the FineBadminton data, and the CoachAI datasets were not verified on their repos.
- No independent accuracy reviews of the badminton apps.
