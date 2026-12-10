# 1080p 后期超分定版规范（720p 视频本体超分 + 1080p UI/字幕重渲染）

- **状态**：已定版（实测通过，全工作室后续 1080p 成片母版通用规范；实测对比数据基于 `IP004` 第 1 集样本，已完结早期 720p 成片保持不动）
- **核心原则**：**只超分 720p 纯净视频本体到短边 `1080p`（横屏 `1920×1080` 或竖屏 `1080×1920`，1.5×），严禁携带 OpenFilm HUD 叠加层或硬字幕直接喂给超分模型；超分结束后再在对应 `1080p` 画布下重新渲染矢量 UI/HUD 与静态黑体字幕。**

---

## 1. 本地算力与管线选型结论

- **硬件与运行环境**：本机 `AMD Radeon RX 7900 XTX`（DirectML GPU 加速）+ `C:\Program Files\Topaz Labs LLC\Topaz Video AI BETA\ffmpeg.exe`（本地已缓存离线授权，`download=0` 可离线调用 `tvai_up` 滤镜）。
- **已验证并淘汰路线**：OpenFilm 内置 `ffmpeg.exe` 的 AMD `sr_amf` 硬件超分滤镜在本机实测报错（`-22 Invalid argument` / 输出纯绿帧 / 挂起），正式淘汰。
- **两段式无损中转链路**（因 Topaz 内置 `ffmpeg.exe` 未编译 GPL `libx264`）：
  1. **阶段 A（纯本体 AI 超分母带）**：使用 Topaz `ffmpeg.exe` 调用 `tvai_up=model=prob-4:scale=2` 后接 `scale=1920:1080:flags=lanczos` 超采样缩回精准 `1080p`，导出 `prores_ks`（`-profile:v 3 -pix_fmt yuv422p10le`）。
  2. **阶段 B（1080p UI/字幕重建与终压）**：使用 OpenFilm `openfilm film render --scale 1.5` 重建矢量 UI/HUD，再用 `D:\openfilm\resources\runtime\ffmpeg\ffmpeg.exe`（`9.0.2`）叠加并压制 `libx264 -crf 15`。

---

## 2. 实测对照基准（以 IP004 第 1 集三段为例，`1280×720 → 1920×1080`，`24 fps`）

### 2.1 段 A：私 HUD 特写（第 1 集 `56.0–62.0s` · 实长 `6.02s` · 原片视频 `4,460 kbps` / 总 `4,663 kbps`）

对比人物近景五官/发丝与倾斜半透系统面板（「专属提示系统 / 异界物资识别 / 待开启 >>」）：

| 模型 / 方案 | 倍数 | 视频码率（总码率 / 体积） | 耗时 | 文字边缘光晕 | 人脸模糊 | 噪点放大 | 结论 |
|---|---:|---|---:|---|---|---|---|
| `Lanczos (CRF 15)` | `1.5×` | `6,551 kbps`（`6,748` / `4,956 KB`） | `1.19s` | 无 | **明显偏糊**（瞳孔/唇纹/毛领软化） | 无 | 淘汰（糊） |
| `zscale + hqdn3d + cas (CRF 15)` | `1.5×` | `8,630 kbps`（`8,822` / `6,479 KB`） | `1.68s` | **轻度黑/白边光晕** | 无（但发丝显生硬） | **显著放大**（皮肤块状纹理推高码率） | 淘汰（噪点+光晕） |
| **`Topaz prob-4 default`** | `1.5×`（`2×`超采样） | `5,402 kbps`（`5,602` / `4,114 KB`） | `8.42s` | **无光晕，小字锐度自然** | **无模糊，皮肤/织物零蜡像感** | **无放大，雪景干净** | **采用（首选）** |
| `Topaz prob-4 tuned`（温和参数） | `1.5×`（`2×`超采样） | `5,012 kbps`（`5,213` / `3,828 KB`） | `8.28s` | 无光晕 | 极轻微柔和（微纹理略平于 `default`） | 无 | 备选（强降噪需求时） |
| `Topaz ahq-12` | `1.5×`（`2×`超采样） | `6,711 kbps`（`6,908` / `5,073 KB`） | `9.86s` | **细字锯齿+轻振铃**（小字行/边框扫光过锐） | 无（发梢偏脆） | 轻度放大（扫光噪纹变重） | 备选（仅低锐度软糊底片补细节用） |

> **模型选用条件**：`prob-4 default` 为全季常规主力；`prob-4 tuned` 用于画面底噪偏重需强降噪的镜头；`ahq-12` 仅作备选，限底片明显偏软且经 1:1 核验无小字振铃锯齿时启用。

### 2.2 段 B：公播磨砂 HUD（底片 `11.5–16.5s` `5.01s` `8,429 kbps` ＋ 公播 UI 模板前 `4.80s`）

对比「先在 720p 叠好 HUD 再整体超分」与「先超分干净底片再 1080p 重建 OpenFilm 公播 HUD」：

| 方案组 | 倍数 | 视频码率（总码率 / 体积） | 耗时 | 文字边缘光晕与 UI 锐度 | 人脸/背景/噪点 | 结论 |
|---|---:|---|---:|---|---|---|
| 对照组：720p 叠 HUD 后直接 `Topaz prob-4` 整片超分 | `1.5×` | `14,610 kbps`（`14,785` / `8,663 KB`） | `7.32s` | **不通过**：顶栏 `田啸 / 1.28亿 在线`、`1px` 切角边线笔画肥厚振铃；弹幕小字轻锯齿，磨砂层次受损 | 误把 UI 锐边当高频噪点推高至 `14.6 Mbps` | **禁止** |
| 方案组 B1：先 `prob-4` 超分底片 → OpenFilm `--scale 1.5` 直出 MP4 | `1.5×` | `2,596 kbps`（`2,791` / `1,636 KB`） | `27.89s` | **矢量满分**：零光晕零锯齿，且完整保留 CSS `backdrop-filter: blur()` 实时背景磨砂 | **背景欠码**：OpenFilm 直出默认 `~2.6 Mbps`，暗部冬衣与雪花轻微涂抹 | 仅限对背景低要求预演 |
| **方案组 B2（定版推荐）**：先 `prob-4` 超分底片 → OpenFilm `--alpha --scale 1.5` 导出透明 `.mov` → `ffmpeg libx264 -crf 15` 合成 | `1.5×` | `13,856 kbps`（`13,860` / `8,301,509 B`） | Alpha `13.89s` + 合成 `1.61s` + 底片超分 `~7s` | **矢量满分**：全部字体、声波与 SVG 切角边框 `1080p` 原生锐利；注：独立 `--alpha` 通道不会模糊下层视频背景，呈现纯净半透底卡 | **背景满分**：人群暗部、屏幕人脸与飞雪保留 `CRF 15` 完整锐度与胶片细节 | **采用（正剧推荐）** |

> 若某镜头 UI 明确要求对背后动态画面产生真实 CSS `backdrop-filter: blur()` 高斯模糊，可改用半透深色卡片底色近似，或在 `ffmpeg` 对局部区域先叠局部模糊层后再贴 `--alpha` UI；除极短静态 HUD 外，避免用 OpenFilm `2.6 Mbps` 默认直出压制高动态雪景正片。

### 2.3 段 C：手机大字硬字幕（`22.5–28.5s` `6.00s` · 原干净底片 `5,022 kbps` vs 硬字幕版 `5,070 kbps`）

对比「直接超分 720p 烧录字幕成片」与「先超分干净底片再 1080p ASS 重压」：

| 方案组 | 倍数 | 视频码率（总码率 / 体积） | 耗时 | 文字边缘光晕 | 人脸与背景 | 结论 |
|---|---:|---|---:|---|---|---|
| 对照组：直接 `prob-4` 超分 720p 硬字幕版 | `1.5×` | `6,149 kbps`（`6,354` / `4,655 KB`） | `8.73s` | **轻微过冲晕影**：`哥，我不饿，你吃吧` 笔划内角与外描边交界有细微 AI 振铃，鞋带重叠处外边轻度糊连 | 双人面部与夜景建筑正常 | **禁止** |
| **方案组（定版推荐）**：先 `prob-4` 超分干净母版 → 1080p 重渲染 ASS（`PlayRes 1920×1080`） | `1.5×` | `6,164 kbps`（`6,385` / `4,678 KB`） | `8.47s` | **零光晕零锯齿**：`72px` 主字 + `5.7px` `#070B14` 描边 + `2.7px` 阴影数学抗锯齿，与对照组同等码率与耗时 | 双人面部、发丝、毛衣纹理自然清晰，无噪点放大 | **采用（定版）** |

---

## 3. 全季推荐参数模板

### 3.1 步骤一：720p 纯净底片（不含 UI/HUD 与硬字幕）→ 1080p ProRes 母带

> **注意**：`tvai_up` 只按离散整数倍执行内部模型推理；实测只写 `scale=0:w=1920:h=1080` 仍会输出 `2560×1440`（2×）。**必须**显式串联 `,scale=1920:1080:flags=lanczos` 完成 `2× → 1.5×` 超采样。

```powershell
$env:TVAI_MODEL_DIR = "C:\ProgramData\Topaz Labs LLC\Topaz Video AI BETA\models"
$env:TVAI_MODEL_DATA_DIR = "C:\ProgramData\Topaz Labs LLC\Topaz Video AI BETA\models"

& "C:\Program Files\Topaz Labs LLC\Topaz Video AI BETA\ffmpeg.exe" -y -hide_banner `
  -i <clean_720p.mp4> `
  -vf "tvai_up=model=prob-4:scale=2:device=0:vram=0.9:download=0:estimate=0,scale=1920:1080:flags=lanczos" `
  -c:v prores_ks -profile:v 3 -pix_fmt yuv422p10le -an <upscaled_1080p_clean.mov>
```

- **模型**：`prob-4`（Proteus v4，全参数默认 `0`）。
- **倍数**：`720p → 2× AI → 1080p (1.5×)`。
- **吞吐预期**：`RX 7900 XTX` 实测约 `1.4s 算力 / 1s 24fps 视频`，单集 `70–95s` 纯净母带约 `1.6–2.3 分钟` 完成。

### 3.2 步骤二：1080p OpenFilm UI 重渲染（Alpha 透明叠加）

- 将纯叠加网页轨（`ov_live_hud.html` 等，不含底片视频或单独导出纯 UI 工程）渲染为 `1080p` 透明 ProRes：

```powershell
openfilm film render <ui_only_film.html> <start-end> --alpha --scale 1.5 --fps <24|30> --out <ui_1080p_alpha.mov>
```

### 3.3 步骤三：1080p 单通双出合成（纯净母版＋硬字幕发布版零二压）

- **单通双出零二压管线（`后期/渲染.mjs` 现役默认工艺）**：在同一次 FFmpeg `filter_complex` 中完成底片叠层与调色后，用 `[vfinal]split=2[vclean][vsub_in]` 一路直出**纯净母版**、另一路经 `ass=<subs_1080p.ass>:fontsdir=fonts` 直出**硬字幕发布版**（避免二次有损重编码，同时写入 `H.264 High`、`bt709` 与 `+faststart`）：

```powershell
& "D:\openfilm\resources\runtime\ffmpeg\ffmpeg.exe" -y -hide_banner `
  -i <upscaled_1080p_clean.mov> -i <ui_1080p_alpha.mov> -i <mixed_audio_source> `
  -filter_complex "[0:v][1:v]overlay=0:0:shortest=1,format=yuv420p,split=2[vclean][vsub_in];[vsub_in]ass=<subs_1080p.ass>:fontsdir=fonts[vsub]" `
  -map "[vclean]" -map "2:a" -c:v libx264 -profile:v high -crf 15 -preset medium -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a copy -movflags +faststart <episode_1080p_clean_master.mp4> `
  -map "[vsub]"   -map "2:a" -c:v libx264 -profile:v high -crf 15 -preset medium -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a copy -movflags +faststart <episode_1080p_subtitled.mp4>
```

- **1080p 手机大字硬字幕发布版**（基于 720p `48px` 按 `1.5×` 等比重算 `PlayRes 1920×1080` ASS 样式，与实测 `sub_1080p.ass` 一致）：
  - `PlayResX: 1920`，`PlayResY: 1080`
  - `MobileMain`：`Fontname=Noto Sans SC`，`Fontsize=72`（内心独白建议 `69`），`Bold=-1`，`Spacing=3`，`Outline=5.7`，`Shadow=2.7`，`MarginL=72`，`MarginR=72`，`MarginV=54`
    - 字体文件：静态 `NotoSansSC-Bold.ttf`（由 `NotoSansSC-VF.ttf` 经 `fontTools.varLib.instancer wght=700` 派生，SIL OFL 1.1 免费商用），建议存放在通用 `素材库/字体/` 或项目 `交付/OpenFilm工程/<UI模板工程>/fonts/`；禁止仅给 `libass` 喂 VF 文件（`libass 0.17.5` 经 `fontsdir` 或 DirectWrite 加载 VF 均会回落到 `NotoSansSC-Thin`，2026-11-27 实测）。`fontsdir` 建议在工作目录下使用相对路径（如 `fonts`）以避开 Windows 盘符冒号转义；首次压制加 `-loglevel verbose` 确认 `fontselect` 命中 `NotoSansSC-Bold`（2026-11-27 1 帧 `1920×1080` 实测通过：字重扎实无粘连、无缺字、描边与阴影锐利）。
  - 使用 `-vf "ass=<subs_1080p.ass>:fontsdir=fonts"` 烧录并压制 `-c:v libx264 -crf 15 -preset medium -pix_fmt yuv420p -c:a copy`。
- **`9:16` 竖屏 `1080×1920` 短剧兼容口径**：Topaz 超采样末尾改为 `,scale=1080:1920:flags=lanczos`；ASS 样式由编译管线自动切换为 `PlayResX: 1080`、`PlayResY: 1920`、`Fontsize=58`（内心 `55`）、`MarginL=70`、`MarginR=140`、`MarginV=269`（右侧留足 `13% / 140px` 避开抖音/红果头像点赞栏与底部文案区，四类 HUD 叠层同步切 `1080×1920` 自适应视口）。

<a id="upscale-pitfalls"></a>
### 3.4 批量超分防坑检查（实测必过）

1. **真伪 `1080p` 原生底片核验**：对工程目录中已显示 `1920×1080` 的片段，超分前须回查原始回片分辨率与编码时间，严防曾被普通 FFmpeg Lanczos 预放大的 `720p` 片段骗过管线 `isLowRes` 检测而静默跳过 Topaz。
2. **精确帧裁切与尾帧丢帧校验**：从长原片裁段送入 Topaz 时，优先用滤镜级 `trim=start_frame=S:end_frame=E,setpts=PTS-STARTPTS` 锁死起止帧号（替代关键帧模糊 `-ss`）；出片后必跑 `ffprobe -count_packets` 核对 `nb_read_packets`，若 `tvai_up` 末尾冲刷少 `1` 帧，须做单帧尾帧克隆补齐（`tpad=stop_mode=clone` 配合 `-frames:v`），防止多镜累计造成后半集口型与配音漂移。
3. **派生镜先超分后变速/推镜**：含慢放、定格或 `zoompan` 微推镜的 `720p` 镜头，必须先对未变速原生片段完成 Topaz `prob-4` ProRes HQ 超分，再基于无损 `1080p` 母带执行变速与推镜。

---

## 4. 1080p 成片硬性验收标准

1. **封装与双画幅分辨率**：横屏 `1920×1080`（`16:9`）或竖屏 `1080×1920`（`9:16`），`yuv420p`，`bt709`，帧率与原集剪辑工程严格一致（正剧 `24 fps` / 预告 `30 fps`），视频编码 `H.264 High (CRF 15, +faststart)`，常规画面码率 ≥ `5,000 kbps`（复杂雪景/人群允许 `8,000–14,500 kbps`）。**正片母版与发布版**严禁出现 OpenFilm 直出 `~2.6 Mbps` 低码涂抹（内部快速预演可用 B1 方案，须标明「预演、不交付」）。
2. **字幕与 UI 纯净度（零光晕/零锯齿）**：抽检公播顶栏、渐变弹幕、系统面板小字及手机大字字幕 `1:1` 截图，字体外沿与细框线必须锐利干净，无 AI 过冲黑/白边光晕，无 `720p` 放大台阶感。
3. **人物与皮肤质感**：特写面部须保留自然眼睫、瞳孔高光与皮肤过渡，无 `ahq-12` 过锐噪纹、无 `zscale+cas` 块状颗粒感、无过度平滑蜡像感。
4. **声画响度与母版分离**：必须同时交付「1080p 纯净母版（无硬字幕）」与「1080p 手机大字硬字幕版 + 配套 `.vtt`/`.ass`」；若经过 OpenFilm 重导音轨，成片响度对齐内部目标 `-14.0 LUFS`（常规容差 `±1.5 LU`、人耳实听不偏轻/无削波）、真峰值 `≤ -1.0 dBTP`；纯视频替换成片 `-c:a copy` 时需确认与定稿音频包 SHA/时长零偏移。
