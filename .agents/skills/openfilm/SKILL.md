---
name: openfilm
version: "1.6.0"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

拼装 CLI 命令或调用 Topaz/FFmpeg 超分参数前，先读 [工具与声画运维手册](../../../docs/工具与声画运维手册.md)。

## 自动化后期管线与剪辑规范

- **时间线驱动（`timeline.json` SSOT）**：用 `后期 起稿` / `标准化` / `编译` / `渲染` / `一键出片` 完成 1080p/24fps（预告 30fps）标准化与 SHA-256 增量缓存；严禁无差别缩放原生真 `1080p`（`Magi-2`/`Veo`），假 `1080p` 重超分使用 `--强制超分` 或 `--强制超分镜头`。
- **三级分流与公播壳层硬边界**：常规无字底片走 `direct` 跳过 Chromium；OpenFilm 叠层（`live_hud` / `sys_bar` / `loc_badge` / `parallax_25d`、`--alpha` 双通道）**仅承接镜头平面的公播直播外壳、角标、精简 2D 飘字弹幕、时间角标与动态余额条**，严禁硬贴片内无字空板或硬造片内交互式 3D 面板；缺片或 `speed < 0.80` 走 `defect_pack` 兜底，局部穿帮按 `exports/flow_pack/` 备料。
- **剪辑与 `film.html` 实声核查**：改 `film.html` 前先重读并备份；裁净 AI 首尾静滞帧；`<video muted>` 拆轨后必核**逐镜原片实声覆盖**（禁靠全局底噪掩盖漏声，须过 `质检 OpenFilm工程`）；保留清晰口型原生对白；反打切离/切回用 `skipCollapse`/`skipExpand`，弹幕与系统语音遵守先画后弹（`+0.25–0.50s`）与 `0 ms` 零重叠，字幕默认不加 `（心声）` 前缀。
- **离线优先找素材**：按 `get my-media` → `get music-search`/`sfx-search`（用 `--prompt`/`--sec`/`--limit`/`--take`，落选件移出 `assets/`）→ `get image-search`/`video-search`（仅作底衬）顺序选用。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出规范**：禁出 `480p`；终版统一按 [1080p 超分规范](../../../docs/1080p-upscale-spec.md) 合流输出 `1080p`（历史归档底片保留 `720p`），`libx264 -crf 15 yuv420p +faststart` 烧录静态黑体字幕。
2. **响度与全帧验收**：`ebur128` 核 **`-14 LUFS`**（容差 `±1.5 LU`、真峰 `≤ -1.0 dBTP`）；先跑 `openfilm look`，再跑 `openfilm look <目标mp4> --full`（路径在 `--full` 之前）并抽帧实看实听。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)入库：纯净母版入 `成片母版/` 挂 `99 总台` 与目录级 `00 预览.json`，字幕版入 `定稿成片/` 注「仅供审看，勿再超分」，保留唯一正式工程与复用原片并完成 `缓存清理`。
