---
name: openfilm
version: "1.6.0"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

拼装 CLI 命令或调用 Topaz/FFmpeg 超分参数前，先读 [工具与声画运维手册](../../../docs/工具与声画运维手册.md)。

## 自动化后期管线与剪辑规范

- **时间线驱动（`timeline.json`）**：`后期 起稿`/`标准化`/`编译`/`渲染`/`一键出片` 完成 1080p/24fps（预告 30fps）整数帧对齐与 SHA-256 缓存；外挂音与叠层支持 `anchorShotId`/`offsetSec`；禁盲缩真 `1080p`（`Magi-2`/`Veo`），假 `1080p` 强制超分。
- **公播壳层边界**：无字底片走 `direct`；叠层（`live_hud`/`sys_bar`/`loc_badge`/`parallax_25d`、`--alpha` 双通道）**仅承接平面公播外壳、角标、2D 弹幕与余额条**，禁贴片内空板或造 3D 面板；缺片或 `speed < 0.80` 走 `defect_pack`，局修备 `exports/flow_pack/`。
- **防乱剁与 L-Cut**：先顺主线因果与完整同期声，**禁为抠微瑕把原片剁成 `1–2s` 碎块**。引流交锋 `0` 帧硬切配 J/L-Cut；展开期大情感允 `1.5–2s` 空镜、Match Cut 与克制叠化，禁 PPT 转场。后半段崩相致台词短缺时，走干净 **L-Cut**（角标随切点收掉、人声延入下镜留白）或列补镜清单待确认。
- **原声优先与 `film.html`**：改 `film.html` 先备份裁静帧；口型声音可用时**直用自带音轨**（禁无故 `muted: true` 拆音、禁加速 `> 1.05x`、禁违和 TTS 硬盖）；人声尾留 `0.12–0.15s` 护尾；拆轨过 `质检 OpenFilm工程`；弹幕先画后弹（`+0.25–0.50s`）、`0 ms` 零重叠，字幕不加 `（心声）`。
- **离线优先找素材**：按 `get my-media` → `get music-search`/`sfx-search`（`--prompt`/`--sec`/`--limit`/`--take`，落选移出 `assets/`）→ `get image-search`/`video-search`（仅衬底）。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出规范**：禁出 `480p`；终版统一按 [1080p 超分规范](../../../docs/1080p-upscale-spec.md) 合流输出 `1080p`（历史归档底片保留 `720p`），`libx264 -crf 15 yuv420p +faststart` 烧录静态黑体字幕。
2. **响度与实看实听验收**：`ebur128` 核 **`-14 LUFS`**（`±1.5 LU`、真峰 `≤ -1.0 dBTP`）；先跑 `openfilm look`，再跑 `openfilm look <目标mp4> --full`（路径在 `--full` 前），交片前必用 `video=true` 的 **`Gemini 4 Neon/Carbon`** 逐段实看实听成片，禁仅看 `timeline.json` 放行。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)入库：纯净母版入 `成片母版/` 挂 `99 总台` 与目录级 `00 预览.json`，字幕版入 `定稿成片/` 注「仅供审看，勿再超分」，保留唯一正式工程与复用原片并完成 `缓存清理`。
