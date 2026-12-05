---
name: openfilm
version: "1.6.0"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

拼装 CLI 命令或调用 Topaz/FFmpeg 超分参数前，先读 [工具与声画运维手册](../../../docs/工具与声画运维手册.md)。

## 自动化后期管线与剪辑规范

- **时间线驱动（`timeline.json` SSOT）**：用 `后期 起稿`/`标准化`/`编译`/`渲染`/`一键出片` 完成 1080p/24fps（预告 30fps）标准化与 SHA-256 缓存；禁盲缩原生真 `1080p`（`Magi-2`/`Veo`），假 `1080p` 按运维手册强制超分。
- **三级分流与公播壳层边界**：无字底片走 `direct`；OpenFilm 叠层（`live_hud` / `sys_bar` / `loc_badge` / `parallax_25d`、`--alpha` 双通道）**仅承接镜头平面公播外壳、角标、2D 飘字弹幕与动态余额条**，禁贴片内无字空板或硬造片内 3D 面板；缺片或 `speed < 0.80` 走 `defect_pack`，局修按 `exports/flow_pack/` 备料。
- **双阶转场**：开场引流与冲突交锋用动作点/气口 `0` 帧硬切配 `0.15–0.25s` J/L-Cut 声桥，跨时空优先用预留遮挡擦镜、形状匹配切或重低音冲击切；中后期重大情感余韵、生死离别及大跨度昼夜流转处，允许 `1.5–2s` 物证空镜、Match/Smash Cut 与有情绪依据的克制柔和叠化；**禁无动机慢叠化与百叶窗/旋转缩放等 PPT 转场**。
- **`film.html` 与实声核查**：改 `film.html` 前先重读备份并裁净首尾静滞帧；`<video muted>` 拆轨必核**逐镜原片实声覆盖**（禁靠底噪掩漏声，须过 `质检 OpenFilm工程`）并保清晰口型原生对白；切离/切回用 `skipCollapse`/`skipExpand`，弹幕与系统音先画后弹（`+0.25–0.50s`）、`0 ms` 零重叠，字幕默认不加 `（心声）` 前缀。
- **离线优先找素材**：按 `get my-media` → `get music-search`/`sfx-search`（`--prompt`/`--sec`/`--limit`/`--take`，落选移出 `assets/`）→ `get image-search`/`video-search`（仅衬底）。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出规范**：禁出 `480p`；终版统一按 [1080p 超分规范](../../../docs/1080p-upscale-spec.md) 合流输出 `1080p`（历史归档底片保留 `720p`），`libx264 -crf 15 yuv420p +faststart` 烧录静态黑体字幕。
2. **响度与全帧验收**：`ebur128` 核 **`-14 LUFS`**（容差 `±1.5 LU`、真峰 `≤ -1.0 dBTP`）；先跑 `openfilm look`，再跑 `openfilm look <目标mp4> --full`（路径在 `--full` 之前）并抽帧实看实听。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)入库：纯净母版入 `成片母版/` 挂 `99 总台` 与目录级 `00 预览.json`，字幕版入 `定稿成片/` 注「仅供审看，勿再超分」，保留唯一正式工程与复用原片并完成 `缓存清理`。
