---
name: openfilm
version: "1.8.2"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

调命令或 Topaz/FFmpeg 超分参数前先读[运维手册](../../../docs/工具与声画运维手册.md)，剧目专属样式见 `项目/<编号>/制作资料/<编号>专属制作补充.md`。

## 自动化后期管线与剪辑规范

- **时间线驱动（`timeline.json`）**：`后期 起稿`/`标准化`/`编译`/`渲染`/`一键出片` 完成 `1080p`/24fps（含 `Magi-2` 原生 `25fps` 自动转码；预告 `30fps`）帧对齐与缓存；外挂音与叠层支持 `anchorShotId`/`offsetSec`；禁缩真 `1080p`，假 `1080p` 必超分。
- **保同期声顺剪（禁碎剁）**：动剪先顺看标区间，**禁剁成 `1–2s` 碎块**；口型音质可用即保同期声（禁 `muted: true` 拆音、`> 1.05x` 加速与违和 TTS 硬盖）。信息推进 `0` 帧硬切配 J/L-Cut；展开与转折允 `1.5–2s` 空镜、Match Cut 与克制叠化（禁 PPT 转场）；后半崩走 **L-Cut** 或列补镜。
- **C1 公播壳层边界**：无字底片走 `direct`；叠层（`live_hud`/`sys_bar`/`loc_badge`/`parallax_25d`、`--alpha`）**仅管镜头平面公播壳层、纯 2D 飘字、手机大字字幕与零积分错字微修**；片内私域字卡、3D 全息与实景牌匾交视频模型直出，禁贴片内空板或造片内 3D 面板；缺片或 `speed < 0.80` 走 `defect_pack`，局修备 `exports/flow_pack/`。
- **声画裁切与体检**：清前导空拍（`< 0.45s`）留 `0.12–0.15s` 护尾；弹幕先画后弹（`+0.25–0.50s`）、`0 ms` 零重叠，字幕不加 `（心声）`；出片前过 `质检 OpenFilm工程`。
- **离线找素材**：`get my-media` → `get music-search`/`sfx-search`（落选移出 `assets/`）→ `get image-search`/`video-search`（仅衬底）。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出规范**：禁 `480p`；终版依[1080p 超分规范](../../../docs/1080p-upscale-spec.md)导出 `1080p`（归档底片留 `720p`），`libx264 -crf 15 yuv420p +faststart` 烧静态黑体字幕。
2. **响度与盲看验收**：整片核 **`-14 LUFS`**（`±1.5 LU`，真峰 `≤ -1.0 dBTP`），**逐句核主对白响度差 `≤ 4.0 LU`**（同句拆分 `≤ 1.0 dB`，轻声不响过喊声，尾音效禁骤炸 `> 3 dB`）；跑 `openfilm look` 与 `openfilm look <目标mp4> --full`。成片必派**不读 `timeline.json`/`film.html` 的独立只读多模态子代理（`invoke_subagent` `Model` 取 `pro` / `inherit`，见[模型路由策略](../../../配置/模型路由策略.md)）**逐段盲看，禁只看源码放行。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)归档：母版挂入 `成片母版/` 与 `99 总台`，字幕版存入 `定稿成片/`，留唯一正式工程并执行 `缓存清理`。
