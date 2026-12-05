---
name: skill-index
version: "2.2.0"
description: 工作室 9 个现役制作 Skill 唯一路由索引、触发排除规则、外部 Skill 隔离与统筹仲裁入口。
---

# 制作 Skill 路由索引（SKILL-INDEX）

**加载清单**：多岗串联或排查审计时开头标明已加载 Skill、版本与参考文件；常规单岗直接交付。

## 9 个现役 Skill 路由表

| Skill | 版本 | 负责 | 触发词 | 排除与转交 | 按需参考 |
| --- | --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 2.2.0 | 快节奏漫剧改编、砍前戏事中入局、去 AI 翻译腔、`S1–S3`/`L1–L3`、认知差与系统精简播报 | 原文、分集、大纲、改编、剧本、对白 | 不写镜号（→`jimeng-video-prompts`）；不定妆（→`comic-image-assets`）；不剪片（→`openfilm`） | `references/取材与规划.md`、`assets/分场剧本.md` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 1.5.0 | 定妆换装、四视图、场景道具、四层 UI/HUD、关键帧修图与纹理排查 | 定妆、换装、四视图、补视角、UI、HUD、包装、关键帧 | 不排运镜（→`jimeng-video-prompts`）；不审片（→`comic-media-review`） | `references/{角色服化道设计,参考选择与阶段连续,场景与关键帧}.md`、`assets/定妆与局部编辑.md` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 2.2.0 | A/B 双轨与文武分流、自然导演段出词、全清晰单图与首帧把关、片内成品 UI 直出、连戏与送前核对 | 分镜、镜头、提示词、`Magi-2`、Seedance、`A/B双轨`、`{{ref}}`、SHOT | 不导出（→`openfilm`）；不定美术（→`comic-image-assets`）；不审片（→`comic-media-review`） | `references/{场面调度与声画,输入与参考选择,改稿与送前核对}.md` |
| [comic-audio](comic-audio/SKILL.md) | 1.4.0 | 声线、读法、配乐音效、声桥、混音与 `BreezeBlue` 兜底 | 配音、声线、读法、配乐、BGM、音效、声桥、混音 | 不改 `film.html`（→`openfilm`）；不核版权（→`comic-rights-release`） | `assets/剪辑取用表.md` |
| [comic-production](comic-production/SKILL.md) | 1.2.0 | 排期、预算核算、复盘与待办清理 | 排期、工期、预算、成本、核算、复盘 | 不做设计；不查权（→`comic-rights-release`） | `references/复盘.md` |
| [comic-media-review](comic-media-review/SKILL.md) | 1.4.6 | 高清多帧先挑刺、审看图文音视、旧片优先防烧积分、B 轨 2 次抽崩止损、修法与复查 | 审片、质检、验收、回看、定妆检查、返修 | 不改时间线（→`openfilm`）；不改剧本（→`comic-studio`）；不查权（→`comic-rights-release`） | 无 |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.2.0 | 查原著/素材/字体授权与发布清单 | 版权、授权、来源、许可、CC0、合规、发布包 | 不改稿导出；不记账（→`comic-production`） | 无 |
| [openfilm](openfilm/SKILL.md) | 1.6.0 | `timeline.json`、`film.html`、硬切抽声、镜头平面公播 HUD 壳层、字幕、`1080p`/`720p`、`-14 LUFS`、`look --full`、`99 总台` | 剪辑、时间线、`timeline.json`、`film.html`、OpenFilm、字幕、`1080p`、`look --full` | 不造片内 3D 面板；不代分镜（→`jimeng-video-prompts`）；不代审片（→`comic-media-review`） | 无（`docs/工具与声画运维手册.md`） |
| [blender-mcp](blender-mcp/SKILL.md) | 1.1.0 | Blender 5.2 MCP、真三维离线道具、空屏四点跟踪、沙箱与显存锁 | Blender、MCP、3D 扫描、HIP 渲染、空屏跟踪 | 片内 3D 全息交视频模型直出；镜头平面公播壳子走 `openfilm`；不改剧本（→`comic-studio`） | 无 |

## 统筹仲裁规则

- **分镜（`jimeng-video-prompts`）、剪辑（`openfilm`）、审片（`comic-media-review`）抢活时由统筹定**：① 未出片或改机位/提示词 → `jimeng-video-prompts`；② 已有回片排 `film.html`/叠层/导出 → `openfilm`；③ 判通过与返修时窗 → `comic-media-review`。多岗不并改同一交付物。

## 上下文治理硬规则

1. **先登记再用**：新 Skill 须先入表登记触发词与排除项，否则禁加载。
2. **退役隔离**：退役 Skill 移出并改名 `DO-NOT-LOAD`（见 [DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)）。
3. **体积上限**：`SKILL.md ≤ 9,000 B`、`references/*.md ≤ 6,000 B`、`.agents/skills/ ≤ 52,000 B`。
4. **禁全文加载**：`任务记录/*`、`工作室/资料来源/创作方法出处.md` 等大文件按节读取。
5. **外部 Skill 隔离**：未显式点名禁调全局 `dreamina-canvas-cli` / `xyq-*`；`moke` MCP 免本地安装（0 占热池），仅 10% 遇难时派只读子代理 `search_materials`/`get_material`/`read_skill_file`/`render_prompt`（禁 `get_skill_install_info`）提炼短词干。
6. **记录瘦身**：`任务记录/*.md` 现役正文 `≤ 10,240 B`，历史死链已从上下文审计豁免。
7. **多模态隔离**：`> 10 MB` 或 `> 20s` `.mp4` 及批量抽帧委托子代理按集隔离，只回传时窗结论。
