---
name: skill-index
version: "2.1.10"
description: 工作室 9 个现役制作 Skill 唯一路由索引、触发排除规则、外部 Skill 隔离与统筹仲裁入口。
---

# 制作 Skill 路由索引（SKILL-INDEX）

**加载清单**：多岗串联或排查审计时开头标明已加载 Skill、版本与参考文件；常规单岗直接交付。

## 9 个现役 Skill 路由表

| Skill | 版本 | 负责 | 触发词 | 排除与转交 | 按需参考 |
| --- | --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 2.1.2 | 改编分集、落袋闭环、`S1–S3`/`L1–L3`、认知差、系统播报与群像 | 原文、分集、大纲、改编、剧本、对白 | 不写镜号（→`jimeng-video-prompts`）；不定妆（→`comic-image-assets`）；不剪片（→`openfilm`） | `references/取材与规划.md`、`assets/分场剧本.md` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 1.4.3 | 定妆换装、四视图、场景道具、四层 UI/HUD、关键帧修图 | 定妆、换装、四视图、补视角、UI、HUD、包装、关键帧 | 不排运镜（→`jimeng-video-prompts`）；不审片（→`comic-media-review`） | `references/{角色服化道设计,参考选择与阶段连续,转绘多视图与拼板,生图纹理与局部返修,场景与关键帧}.md`、`assets/定妆与局部编辑.md` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 2.1.7 | A/B 双轨与三元分端、读图、8 段去重、片内成品 UI 直出、连戏锁与预算读回 | 分镜、镜头、提示词、`Magi-2`、Seedance、`A/B双轨`、`{{ref}}`、SHOT | 不导出（→`openfilm`）；不定美术（→`comic-image-assets`）；不审片（→`comic-media-review`） | `references/{场面调度与声画,输入与参考选择,改稿与送前核对,节点读回与交接核对,体积核对与回片反查,提示词预算表}.md` |
| [comic-audio](comic-audio/SKILL.md) | 1.3.3 | 声线、读法、配乐音效、声桥、混音与取用表 | 配音、声线、读法、配乐、BGM、音效、声桥、混音 | 不改 `film.html`（→`openfilm`）；不核版权（→`comic-rights-release`） | `assets/剪辑取用表.md` |
| [comic-production](comic-production/SKILL.md) | 1.1.0 | 排期、预算核算、复盘与待办清理 | 排期、工期、预算、成本、核算、复盘 | 不做设计；不查权（→`comic-rights-release`） | `references/复盘.md` |
| [comic-media-review](comic-media-review/SKILL.md) | 1.4.6 | 高清多帧先挑刺、审看图文音视、旧片优先防烧积分、B 轨 2 次抽崩止损、修法与复查 | 审片、质检、验收、回看、定妆检查、返修 | 不改时间线（→`openfilm`）；不改剧本（→`comic-studio`）；不查权（→`comic-rights-release`） | 无 |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.1.0 | 查原著/素材/字体授权与发布清单 | 版权、授权、来源、许可、CC0、合规、发布包 | 不改稿导出；不记账（→`comic-production`） | 无 |
| [openfilm](openfilm/SKILL.md) | 1.5.6 | `timeline.json`、`film.html`、硬切抽声、镜头平面公播 HUD 壳层、字幕、`1080p`/`720p`、`-14 LUFS`、`look --full`、`99 总台` | 剪辑、时间线、`timeline.json`、`film.html`、OpenFilm、字幕、`1080p`、`look --full` | 不造片内 3D 面板；不代分镜（→`jimeng-video-prompts`）；不代审片（→`comic-media-review`） | 无（`openfilm skill film/media`） |
| [blender-mcp](blender-mcp/SKILL.md) | 1.0.1 | Blender 5.2 MCP、真三维离线道具与已拍空屏四点跟踪、Cycles HIP 渲染 | Blender、MCP、3D 扫描、HIP 渲染、空屏跟踪 | 片内 3D 全息交视频模型直出；镜头平面公播壳子走 `openfilm`；不改剧本（→`comic-studio`） | 无 |

## 统筹仲裁规则

- **分镜（`jimeng-video-prompts`）、剪辑（`openfilm`）、审片（`comic-media-review`）抢活时由统筹定**：① 未出片或改机位/提示词 → `jimeng-video-prompts`；② 已有回片排 `film.html`/叠层/导出 → `openfilm`；③ 判通过与返修时窗 → `comic-media-review`。多岗不并改同一交付物。

## 上下文治理硬规则

1. **先登记再用**：新 Skill 须先入表登记触发词与排除项，否则禁加载。
2. **退役隔离**：退役 Skill 移出并改名 `DO-NOT-LOAD`（见 [DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)）。
3. **体积上限**：`SKILL.md ≤ 9,000 B`、`references/*.md ≤ 6,000 B`、`.agents/skills/ ≤ 80,000 B`。
4. **禁全文加载**：`任务记录/*`、`工作室/资料来源/创作方法出处.md` 等大文件按节读取。
5. **外部 Skill 隔离**：未显式点名禁调全局 `dreamina-canvas-cli` / `xyq-*`；`mokeaigc.com` / `moke` MCP 免本地安装（0 占技能树预算），授权后仅派只读子代理 `skill:read`/`prompt:read` 提炼 `300–800` 字本土化改写。
6. **记录瘦身**：`任务记录/*.md` 现役正文 `≤ 10,240 B`，超限全稿迁入 `任务记录/历史归档/`。
7. **多模态隔离**：`> 10 MB` 或 `> 20s` `.mp4` 及批量抽帧委托子代理按集隔离，只回传时窗结论。
