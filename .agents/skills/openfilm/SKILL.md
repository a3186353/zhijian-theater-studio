---
name: openfilm
version: "1.5.6"
description: 使用 OpenFilm 编辑 `film.html` 时间线与 `window.film` 透明叠层页，执行拼片剪辑、字幕叠加、`1080p`/`720p` 导出、`-14 LUFS` 混音与 `look --full` 验收。
---

# OpenFilm

<a id="openfilm"></a>

工程目录用 **`cmd /c npx -y openfilm@latest`** 调用 CLI（禁直调 `app.asar.unpacked\...\openfilm.mjs` 防缺包，亦不写死 `_npx` 路径）；缺 `ffmpeg`/`ffprobe` 时将 `runtime\ffmpeg`（默认 `D:\openfilm\resources\runtime\ffmpeg`）临时加入 `PATH`。

## 自动化后期管线（`timeline.json` SSOT）

- **起稿与标准化**：用 `node 工作室/入口/工作室.mjs 后期 起稿` 扫描新集音频/底片或反编译旧 `film.html` 生成 `timeline.json`；`后期 标准化` 按实剪区间与 SHA-256 增量缓存统一底片为 `1920×1080 @ 24fps bt709`（预告 `30fps`）与 `48kHz` 音频（`--档位 preview` 走 Lanczos 秒出，`--档位 master` 串行加 `.gpu-render.lock` 调 Topaz `prob-4` 超分 `720p` 片段；超分前必核底片真实原生分辨率并校验输出帧数防丢尾帧，细则见[超分防坑检查](../../../docs/1080p-upscale-spec.md#upscale-pitfalls)）。
- **三级分流与双通道合流**：`85%+` 常规镜走 `direct` 纯底片直出跳过 Chromium 渲染；仅镜头平面的 `live_hud` / `sys_bar` / `loc_badge` / `parallax_25d` 活跃窗调 `openfilm render --alpha`（含 `HUD_DUAL_PASS_V2` 与离线 Three.js 光学辉光壳层，在 FFmpeg 窗口内按蒙版合流毛玻璃与 Screen 辉光）缓存复用并绑定 UI 音效；`defect`（缺片或 `speed < 0.80`）垫占位卡并导出 `exports/defect_pack/`（清单、切片、FCP7 XML 与 EDL）交人工兜底，运行 `后期 一键出片` 出双版成片；局部穿帮备料（`exports/flow_pack/<镜号>/`）依[最小代价顺位](../../../AGENTS.md#交付与返修)生成。
- **参数化 HUD 字段速查**：`overlays[]` 支持 `theme`（`glacial`|`cyan`|`gold`|`amber`|`crimson` 或色板对象）、`sys_bar` 的 `warnTheme`、局部 `tuning`（覆盖 `backdropBlurPx`、`glowIntensity`、`tiltYDeg`、`particleDensity` 等光学常量）；`parallax_25d` 支持 `bgSrc`、`fgSrc`、`scaleFrom`/`scaleTo`、`panX`/`panY` 与 `particles`。

## 剪辑、`film.html` 与内库素材取用

- **非破坏编辑**：改 `film.html` 前先重读并时间戳备份，保 `locked` 轨与 `overrides`；删 `assets/` 前先清引用。
- **时间线与 B 轨剪辑**：`<section>` 自上而下叠层；用 `#t=in,out`、`at`、`speed`、`volume` 编辑并裁净 AI 首尾静滞帧；承接**跨空间 `0` 帧冷暖硬切、峰值抽冷骤静及三拍 `Cut-on-Action` 快切**；底噪、带通漏音、J/L-Cut 与收乐拍点遵 [comic-audio](../comic-audio/SKILL.md)。
- **公播 HUD 与零剧透**：依[动态特效与片内 UI 边界](../../../AGENTS.md#选择创作和制作依据)，OpenFilm 叠层**仅承接镜头平面的公播外壳（角标、精简弹幕、字幕、时间角标与动态余额/进度条）**，禁替无字空板硬贴或硬造片内 3D 面板；避让系统/内心语音，预警时弹幕音轨压底；反打切离用 `skipCollapse: true`、切回用 `skipExpand: true`。**先画后弹（`+0.25–0.50s`）**；外文带 `译 ...` 并入 `.vtt` 且与配音逐字一致；语音弹幕单轨 **`0 ms` 零重叠**（间隔 `70–140 ms`）；近战与停播禁挂框，淘汰 `3s+` 黑弹窗。
- **四级找素材（离线优先）**：① `get my-media --prompt "<词>"`；② `get music-search` / `sfx-search`（参数为 `--prompt`/`--sec`/`--limit`/`--take`，禁写 `--query`；落选试听件须移出 `assets/` 防孤立资产报错）/ `sticker` 与社区特效结合画面语境实听后 `--take <id>`；③ `get image-search` / `video-search`（英文 ≤100 字，仅作底衬，禁直剪正片）；④ 前三级均缺且经确认才付费。
- **先核声画再渲染**：画外音先合成干声实测秒数再定槽，微表演单列留白预算；`<video muted>` 拆轨后必核**逐镜原片原声覆盖**（禁靠全局合成底噪床 `amb_*master*` 掩盖漏声，防裁短误切警报/反应/环境声，须过 `质检 OpenFilm工程` 零预警）；清晰口型保原生对白；字幕默认统一纯净主样式，**未获明确要求不加 `（心声）` 前缀**；混音前 `astats` 查削波。

<a id="720p-导出-14-lufs-与-look---full-验收"></a>
## `1080p`/`720p` 导出、`-14 LUFS` 与 `look --full` 验收

1. **导出与合流**：禁出 `480p`；终版统一走 `后期 一键出片` 双通道合流输出 `1080p`（`1920×1080`，见 `docs/1080p-upscale-spec.md`，禁整片直跑低码率 `openfilm render` 压底片；历史归档底片保留 `720p`），`libx264 -crf 15 yuv420p +faststart` 码率 `1080p ≥ 5 Mbps`（`720p` 历史片 `≥ 4.5 Mbps`）并以静态 `Noto Sans SC` Bold 烧录字幕。
2. **响度校验**：`ffmpeg -af ebur128` 核 **`-14 LUFS`**（容差 `±1.5 LU`、真峰 `≤ -1.0 dBTP`、零削波）。
3. **强制 `look --full`**：先跑 `openfilm look`，再跑 **`openfilm look <目标mp4> --full`**（目标路径必须在 `--full` 之前，否则新版 CLI 会静默退回普通抽帧）扫全帧零白闪、跳帧、异常静帧与非计划黑帧并抽帧查安全区。

## `99 总台` 与 `缓存清理` 收尾

按[完结收尾流程](../../../工作室/制作工作流.md#剧集与预告完结收尾流程)归档：纯净母版入 `成片母版/` 挂 `99 总台` 与 `00 成片母版预览.json`，字幕版入 `定稿成片/` 注「仅供审看，勿再超分」；保留唯一正式工程与复用原片，执行 `缓存清理`（`.openfilm/cache|logs|chat`、未用 `assets/`、废工程及失效 `recent`）。
