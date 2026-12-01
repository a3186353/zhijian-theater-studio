---
name: skill-index
version: "2.1.0"
description: 工作室 9 个现役制作 Skill 唯一路由索引、触发排除规则、外部 Skill 隔离与统筹仲裁入口。
---

# 制作 Skill 路由索引（SKILL-INDEX）

本页登记 `.agents/skills/` 全部现役 Skill。**加载清单**：多岗串联或排查审计时，开头标明加载的 Skill、版本与 `references/`；常规单岗直接交付，不刷未加载表。

## 9 个现役 Skill 路由表

| Skill | 版本 | 负责 | 触发词 | 排除与转交 | 按需参考 |
| --- | --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 2.1.0 | 改编分集、落袋闭环、`S1–S3`/`L1–L3`、三方认知差、系统播报与群像分场 | 原文、分集、大纲、改编、剧本、对白 | 不写镜号机位（转 `jimeng-video-prompts`）；不定妆（转 `comic-image-assets`）；不剪片（转 `openfilm`） | `references/取材与规划.md`、`assets/分场剧本.md` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 1.4.0 | 定妆换装、四视图、场景道具、通用四层 UI/HUD、关键帧修图 | 定妆、换装、四视图、补视角、UI、HUD、包装、关键帧 | 不排运镜（转 `jimeng-video-prompts`）；不验收（转 `comic-media-review`） | `references/角色服化道设计.md`、`references/参考选择与阶段连续.md`、`references/转绘多视图与拼板.md`、`references/生图纹理与局部返修.md`、`references/场景与关键帧.md`、`assets/定妆与局部编辑.md` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 2.1.0 | A/B 双轨与三元分端、多模态读图、8 段去重、连戏锁与预算读回 | 分镜、镜头、提示词、`Magi-2`、Seedance、`A/B双轨`、`{{ref}}`、SHOT | 不导出（转 `openfilm`）；不定美术（转 `comic-image-assets`）；不审片（转 `comic-media-review`） | `references/场面调度与声画.md`、`references/输入与参考选择.md`、`references/改稿与送前核对.md`、`references/节点读回与交接核对.md`、`references/体积核对与回片反查.md`、`references/提示词预算表.md` |
| [comic-audio](comic-audio/SKILL.md) | 1.3.0 | 声线定调、配音读法、配乐音效、声桥、混音与取用表 | 配音、声线、读法、配乐、BGM、音效、声桥、混音 | 不改 `film.html`（转 `openfilm`）；不核版权（转 `comic-rights-release`） | `assets/剪辑取用表.md` |
| [comic-production](comic-production/SKILL.md) | 1.1.0 | 排期、预算核算、复盘与待办清理 | 排期、工期、预算、成本、核算、复盘 | 不做设计；不查权（转 `comic-rights-release`） | `references/复盘.md` |
| [comic-media-review](comic-media-review/SKILL.md) | 1.4.1 | 审看图文音视、B 轨与 2 次抽崩降维止损、修法与复查 | 审片、质检、验收、回看、定妆检查、返修 | 不改时间线（转 `openfilm`）；不改剧本（转 `comic-studio`）；不查权（转 `comic-rights-release`） | 无 |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.1.0 | 查原著/素材/字体授权与发布清单 | 版权、授权、来源、许可、CC0、合规、发布包 | 不改稿导出；不记账（转 `comic-production`） | 无 |
| [openfilm](openfilm/SKILL.md) | 1.4.0 | `film.html`、硬切抽声、字幕、`1080p`/`720p`、`-14 LUFS`、`look --full`、`99 总台` | 剪辑、时间线、`film.html`、OpenFilm、字幕、`1080p`、`look --full` | 禁加载 `DO-NOT-LOAD`；不代分镜（转 `jimeng-video-prompts`）；不代审片（转 `comic-media-review`） | 无（`openfilm skill film/media`） |
| [blender-mcp](blender-mcp/SKILL.md) | 1.0.0 | Blender 5.2 MCP、3D HUD 扫描线与 Cycles HIP 渲染 | Blender、MCP、3D HUD、HIP 渲染、扫描线 | 不改剧本（转 `comic-studio`）；不剪辑（转 `openfilm`）；不平面审片 | 无 |

## 统筹仲裁规则

- **分镜（`jimeng-video-prompts`）、剪辑（`openfilm`）、审片（`comic-media-review`）抢活时由统筹定**：① 未出片或改机位/提示词/绑参 → `jimeng-video-prompts`；② 已有回片排 `film.html`/叠层/混音导出 → `openfilm`；③ 判通过与否与返修时窗 → `comic-media-review`。多岗串联不并改同一交付物。

## 上下文治理硬规则

1. **先登记再用**：新 Skill 须先在本页登记触发词与排除项，否则禁止加载。
2. **退役隔离**：退役 Skill 移出 `.agents/skills/`、改名 `DO-NOT-LOAD` 且 `allow_implicit_invocation: false`（原 `comic-capcut-post` 见 [DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)）。
3. **体积上限**：`SKILL.md` ≤ **9,000 B**，`references/*.md` ≤ **6,000 B**，`.agents/skills/` 总量 ≤ **80 KB（80,000 B）**。
4. **禁全文加载**：`任务记录/*`、`工作室/资料来源/创作方法出处.md` 等大文件严禁全文加载，仅按章节读取。
5. **外部 Skill 隔离**：未获显式点名时严禁调用全局 `dreamina-canvas-cli` / `xyq-*` 等外部多媒体 Skill，一律走上表链路。
6. **记录瘦身红线**：`任务记录/*.md` 现役正文严格 `≤ 10 KiB（10,240 B）`，超限过程全稿一律拆入 `任务记录/历史归档/`。
7. **多模态体积隔离**：整集/长段 `.mp4`（`> 10 MB` 或 `> 20s`）与批量抽帧审片一律委托子代理按集隔离执行并只回传时窗结论，严禁直读入主对话撑爆上下文。
