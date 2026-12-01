---
name: openfilm
version: "1.4.0"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

在工程目录通过 **`cmd /c npx -y openfilm@latest`** 调用 CLI（Windows 下避开 PowerShell `npx.ps1` 拦截；本机默认安装路径下**禁止直调 `D:\openfilm\resources\app.asar.unpacked\...\openfilm.mjs`** 防缺 `@mediapipe/tasks-vision` 报错，亦不写死本机一次性 `_npx` 哈希路径）；若报缺 `ffmpeg`/`ffprobe`，将本机 `runtime\ffmpeg`（默认 `D:\openfilm\resources\runtime\ffmpeg`）临时加入 `PATH`。

## 剪辑、`film.html` 与内库素材取用

- **非破坏编辑**：编辑 `film.html` 前先重读并建时间戳备份（改坏还原并重跑 `look`），保住 `locked` 轨与 `overrides`；删 `assets/` 前先清 `film.html` 引用；**禁加载 `DO-NOT-LOAD`**。
- **时间线、去呆滞桥接与 B 轨剪辑极**：`<section>` 自上而下叠层；用 `#t=in,out`、`at`、`speed`、`volume` 非破坏编辑（禁硬裁源片），裁净 AI 回片首尾静滞帧直切爆发或悬念峰值；承接导演拆交的**跨空间 `0` 帧冷暖硬切对撞、峰值声浪一刀抽冷骤静包络及三拍 `Cut-on-Action` 快切**；跨镜底噪、带通漏音、J/L-Cut 与收乐拍点遵 [comic-audio](../comic-audio/SKILL.md)。
- **公播 HUD 与零剧透**：2D HTML 仅承接镜头平面轻量叠层、密集小字或精确余额条（禁贴三维空屏，[动态特效规则](../../../AGENTS.md#选择创作和制作依据)）；避让系统/内心语音，预警时弹幕音轨压底；反打切离用 `skipCollapse: true`、切回用 `skipExpand: true`。**先画后弹（`+0.25–0.50s`）**防剧透；外文带 `译 ...` 并入 `.vtt` 且与配音逐字一致；语音弹幕单轨 **`0 ms` 零重叠**（间隔 `70–140 ms`）；近战与停播禁挂框，淘汰 `3s+` 黑弹窗。
- **四级找素材（离线优先）**：① `get my-media --prompt "<词>"`；② `get music-search` / `get sfx-search` / `get sticker` 与社区特效实听后 `--take <id>`；③ `get image-search` / `get video-search`（英文 ≤100 字，仅作底衬/构图，禁直剪正片）；④ 前三级均缺且经确认才付费。
- **先核声画再渲染**：清晰口型保原生对白（禁盲替 TTS 致口型漂移）；区分有意留白与漏配；弹幕 EQ 与声像交错见 `comic-audio`；混音前 `astats` 查削波。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出与画幅合流（防 `h264_amf` 糊片）**：禁出 `480p` 小样；`Magi-2` 直出及超分定版按 `1920×1080`（`1080p`，超分见 `docs/1080p-upscale-spec.md`），历史 `720p` 底片按 `1280×720`，按 `openfilm render --loudness=-14 --fps 24`（预告 `30`）用 `--out <scratch>\<名>.mov` 导 ProRes，**禁直出默认 `.mp4`**，再用 `runtime\ffmpeg\ffmpeg.exe` 转 `libx264 -profile:v high -crf 15 -preset medium -pix_fmt yuv420p`（`+faststart`、`AAC 192k`）并删临时 `.mov`；`ffprobe` 核码率 `≥ 4.5 Mbps`（偏低降 `-crf 12`）。硬字幕烧静态 `Noto Sans SC` Bold（禁 VF；传相对 `fontsdir`）。
2. **响度校验**：`ffmpeg -af ebur128` 核 **`-14 LUFS`**（容差 `±1.5 LU`、真峰 `≤ -1.0 dBTP`、零削波）；异常回轨调混。
3. **强制 `look --full`**：先跑 `openfilm look`，再跑 `openfilm look --full <目标mp4>` 扫全帧零白闪、跳帧、异常静帧与非计划黑帧，抽帧看安全区。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)执行：纯净母版入 `成片母版/` 挂 `99 总台` 与 `00 成片母版预览.json`；字幕版入 `定稿成片/` 注「仅供审看，勿再超分」。保留唯一正式工程与复用原片，做 `缓存清理`（`.film/cache|logs|chat`、未用 `assets/`、试剪废工程及失效 `recent`）。
