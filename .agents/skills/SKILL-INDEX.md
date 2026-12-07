---
name: skill-index
version: "2.4.0"
description: 工作室 9 个现役制作 Skill 唯一路由索引、触发排除规则、外部 Skill 隔离与统筹仲裁入口。
---

# 制作 Skill 路由索引（SKILL-INDEX）

**加载清单**：多岗串联或审计时开头标明已加载 Skill、版本与参考；常规单岗直接交付。

## 9 个现役 Skill 路由表

| Skill | 版本 | 负责 | 触发词 | 排除与转交 | 按需参考 |
| --- | --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 2.3.0 | 漫剧改编、去 AI 味、语言指纹与纯戏剧分场 | 原文、分集、大纲、改编、剧本、对白 | 不写镜号（→`jimeng-video-prompts`）；不定妆（→`comic-image-assets`）；不剪片（→`openfilm`） | `references/取材与规划.md`、`assets/分场剧本.md` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 1.7.0 | 四视图、换装、单品道具、空景与片内带字 3D UI | 定妆、换装、四视图、补视角、UI、HUD、道具、关键帧 | 不排运镜（→`jimeng-video-prompts`）；不审片（→`comic-media-review`） | `references/场景与关键帧.md`、`assets/定妆与局部编辑.md` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 2.3.0 | 按功能判 A/B 轨、20s 分流、自然导演段与参考编排 | 分镜、镜头、提示词、`Magi-2`、Seedance、`A/B双轨`、`{{ref}}`、SHOT | 不导出（→`openfilm`）；不定美术（→`comic-image-assets`）；不审片（→`comic-media-review`） | `references/{场面调度与声画,输入与参考选择,改稿与送前核对}.md` |
| [comic-audio](comic-audio/SKILL.md) | 1.6.1 | 声线读法、配乐音效、声桥、护尾与 `BreezeBlue` | 配音、声线、读法、配乐、BGM、音效、声桥、混音 | 不改 `film.html`（→`openfilm`）；不核版权（→`comic-rights-release`） | `assets/剪辑取用表.md` |
| [comic-production](comic-production/SKILL.md) | 1.2.0 | 排期、预算核算、复盘与待办清理 | 排期、工期、预算、成本、核算、复盘 | 不做设计；不查权（→`comic-rights-release`） | `references/复盘.md` |
| [comic-media-review](comic-media-review/SKILL.md) | 1.7.0 | 高清抽帧盲审、因果与口型核查、定妆回看与返修 | 审片、质检、验收、回看、定妆检查、返修 | 不改时间线（→`openfilm`）；不改剧本（→`comic-studio`）；不查权（→`comic-rights-release`） | 无 |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.2.0 | 素材来源、授权核查与发布清单 | 版权、授权、来源、许可、CC0、合规、发布包 | 不改稿导出；不记账（→`comic-production`） | 无 |
| [openfilm](openfilm/SKILL.md) | 1.8.2 | `timeline.json`、`film.html`、公播壳层、`1080p`/`720p`、`-14 LUFS`、`look --full`、`99 总台` | 剪辑、时间线、`timeline.json`、`film.html`、OpenFilm、字幕、`1080p`、`look --full` | 不造片内 3D；不代分镜（→`jimeng-video-prompts`）；不代审片（→`comic-media-review`） | 无（`docs/工具与声画运维手册.md`） |
| [blender-mcp](blender-mcp/SKILL.md) | 1.2.2 | Blender 5.2 白膜、真三维道具、空屏跟踪与显存锁 | Blender、MCP、白膜、3D 扫描、HIP 渲染、空屏跟踪 | 95% 免碰 3D；片内 3D 交视频模型；平面交 `openfilm`；不改剧本 | 无 |

## 统筹仲裁与上下文治理

- **分镜（`jimeng-video-prompts`）、剪辑（`openfilm`）、审片（`comic-media-review`）抢活由统筹定**：① 未出片/改词 → `jimeng-video-prompts`；② 已出片排叠层导出 → `openfilm`；③ 判通过与返修时窗 → `comic-media-review`，多岗不并改同一交付物。
- **登记与退役**：新 Skill 先入表（改版本须同步第 2 列），退役件移至[DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)。
- **体积与禁全文加载**：`SKILL.md ≤ 9,000 B`、`references/*.md ≤ 6,000 B`、`.agents/skills/ ≤ 52,000 B`；`任务记录/*`（现役 `≤ 10,240 B`）与 `工作室/资料来源/创作方法出处.md` 按节读取。
- **外部隔离**：未显式点名禁调 `dreamina-canvas-cli` / `xyq-*`；`moke` 仅按 [AGENTS](../../AGENTS.md#按任务取用依据) 派只读子代理检索；大媒体交子代理隔离审看。
