---
name: openfilm
version: "1.1.0"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

首次或核对参数时，在工程目录运行 `npx -y openfilm@latest`（或 `openfilm skill film`、`openfilm skill media`）读取完整说明。Windows 下若 PowerShell 策略拦截 `npx.ps1`，改用 `cmd /c npx` 或直调本机缓存 `openfilm.mjs`；若报缺 `ffmpeg`/`ffprobe`，将 `D:\openfilm\resources\runtime\ffmpeg` 临时加入 `PATH`。

## 剪辑与 `film.html` 规则

- **非破坏编辑**：编辑 `film.html` 前先重读现件并复制带时间戳备份（改坏即还原备份并重跑 `look`），保住用户 `locked` 轨道与 `overrides`，仅删改委托范围；删 `assets/` 内文件前必先移除 `film.html` 引用；**禁止加载已退役 `DO-NOT-LOAD`**。
- **时间线结构**：`<section>` 自上而下叠层（前景压后景）；媒体用 `<video>`、`<img>`、`<audio>` 与 `<iframe>`（`window.film` 透明叠加页），配 `src="...#t=in,out"`、`at`、`speed`（免重编码调速）、`volume` 与 `style` 动画，禁止硬裁源片多份。
- **先核声画再渲染**：对齐干声、音乐、音效入出点与 L/J-Cut；混音实听人声清楚、无无意静音或词尾截断，不凭波形或数值代听审。直播语音弹幕统一加轻度带通（`340–3400Hz`）并保持单声道居中双声道（`L==R`，严禁对单声道音频使用含 `c1` 的 `pan` 滤镜），混音前用 `astats` 核验声道平衡。

## `720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出 `720p`（防 AMD `h264_amf` 糊片）**：按项目 `1280×720` 执行 `openfilm render --loudness=-14 --fps 24`（正剧默认 `24`，预告 `30`，与原工程一致）。**禁止用 OpenFilm 默认 `.mp4`（`h264_amf` 会压成 `~0.7–1.1 Mbps` `Main` 糊片）**；改用 `--out <scratch>\<名>.mov` 导出近无损 ProRes `.mov` 中间母版，再用 `D:\openfilm\resources\runtime\ffmpeg\ffmpeg.exe` 走 `-c:v libx264 -profile:v high -crf 15 -preset medium -pix_fmt yuv420p`（附 BT.709 色彩标记、`-movflags +faststart`、`-c:a aac -b:a 192k`）压制纯净无字幕 `720p` MP4 并立即清理临时 `.mov`；压完用 `ffprobe` 核实 **`h264/High` 且视频码率 `≥ 4.5 Mbps`**（极暗或静帧短片若 `-crf 15` 低于 `4.5 Mbps`，降至 `-crf 12` 或设码率下限重压过线）。硬字幕发布版另烧或随附 `.vtt` 分置保存。
2. **响度校验**：导出后跑 `ffmpeg -af ebur128` 核对内部目标 **`-14 LUFS`**（常规容差 `-14 ±1.5 LUFS`、真峰值 `≤ -1.0 dBTP` 且零削波）；超出容差或实听偏轻、压字、失真时回原轨调混。
3. **强制 `look --full`**：先跑 `openfilm look`（核随机双序抽帧与音轨激活），再跑 `openfilm look --full` 全帧扫描零白闪、跳帧、异常静帧与非计划黑帧，并抽帧实看切点与安全区。

## `99 总台` 与 `缓存清理` 收尾

按[剧集与预告完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)执行：`720p` 纯净母版入 `成片母版/` 挂根目录 `99 总台` 与 `00 成片母版预览.json`；字幕发布版入 `定稿成片/` 并在总台二排注「仅供审看，勿再超分」。保留唯一正式工程及后续复用原片，完成 `缓存清理`（`.film/cache|logs|chat`、未用 `assets/`、试剪废工程及用户目录失效 `recent`）。
