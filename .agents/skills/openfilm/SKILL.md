---
name: openfilm
version: "1.1.0"
description: Make videos as web pages with OpenFilm. Use when the user asks for a video, motion graphics, an animation, a launch film, an explainer, a music video, to edit, cut, check or render a film (film.html and pages with window.film), or to open OpenFilm or its Studio.
---

# OpenFilm

<a id="openfilm"></a>

首次或核对参数时，在工程目录运行 `npx -y openfilm@latest`（或 `openfilm skill film`、`openfilm skill media`）读取完整说明。Windows 下若 PowerShell 策略拦截 `npx.ps1`，改用 `cmd /c npx` 或直调本机缓存 `openfilm.mjs`；若报缺 `ffmpeg`/`ffprobe`，将 `D:\openfilm\resources\runtime\ffmpeg` 临时加入 `PATH`。

## 剪辑与 `film.html` 规则

- **非破坏编辑**：编辑 `film.html` 前先重读现件，保住用户 `locked` 轨道与 `overrides`，仅删改委托范围；删 `assets/` 内文件前必先移除 `film.html` 引用。
- **时间线结构**：`<section>` 自上而下叠层（前景压后景）；媒体用 `<video>`、`<img>`、`<audio>` 与 `<iframe>`（`window.film` 透明叠加页），配 `src="...#t=in,out"`、`at`、`speed`（免重编码调速）、`volume` 与 `style` 动画，禁止硬裁源片多份。
- **先核声画再渲染**：对齐干声、音乐、音效入出点与 L/J-Cut；混音实听人声清楚、无无意静音或词尾截断，不凭波形或数值代听审。

## `720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出 `720p`**：按项目 `1280×720` 执行 `openfilm render --loudness=-14 --fps <帧率>` 生成纯净无字幕母版；硬字幕发布版另烧或随附 `.vtt` 分置保存。
2. **响度校验**：导出后跑 `ffmpeg -af ebur128` 实测综合响度近 **`-14 LUFS`**、真峰值 `< -1 dBTP` 且零削波；若压字或失真回原轨调混。
3. **强制 `look --full`**：先跑 `openfilm look`（核随机双序抽帧与音轨激活），再跑 `openfilm look --full` 全帧扫描零白闪、跳帧、异常静帧与非计划黑帧，并抽帧实看切点与安全区。

## `99 总台` 与 `缓存清理` 收尾

按[剧集与预告完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)执行：`720p` 纯净母版入 `成片母版/` 挂根目录 `99 总台` 与 `00 成片母版预览.json`；字幕发布版入 `定稿成片/` 并在总台二排注「仅供审看，勿再超分」。保留唯一正式工程及后续复用原片，完成 `缓存清理`（`.film/cache|logs|chat`、未用 `assets/`、试剪废工程及用户目录失效 `recent`）。
