---
name: skill-index
version: "3.0.0"
description: 9 个现役制作 Skill 路由索引、排除规则与上下文治理。
---

# 制作 Skill 路由索引

**加载清单**：多岗或审计列已载版本；单岗直交。

| Skill | 版本 | 职责 | 触发词 | 排除与转交 |
| --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 3.0.0 | 改编、钩子、脱水 | 原文、分集、改编、剧本 | 禁镜号→`jimeng-video-prompts`；不定妆→`comic-image-assets` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 2.0.0 | 定妆、换装、UI | 定妆、换装、UI、首帧 | 不运镜→`jimeng-video-prompts`；不审片→`comic-media-review` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 3.0.0 | 调度、分流、视频 | 分镜、调度、提示词、`Magi-2` | 不导出→`openfilm`；不定妆→`comic-image-assets` |
| [comic-audio](comic-audio/SKILL.md) | 2.0.0 | 声场、抽静、补音 | 配音、声线、BGM、音效 | 不改 `film.html`→`openfilm`；不签发→`comic-rights-release` |
| [comic-production](comic-production/SKILL.md) | 1.4.0 | 真源、积分、复盘 | 排期、预算、积分、复盘 | 不设计；不签发→`comic-rights-release` |
| [comic-media-review](comic-media-review/SKILL.md) | 2.1.0 | 盲审、最小返修 | 审片、质检、回看、返修 | 不改轨→`openfilm`；不改本→`comic-studio` |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.4.0 | 溯源、核验、留证 | 来源、合规、封面、发布 | 不改稿；不算账→`comic-production` |
| [openfilm](openfilm/SKILL.md) | 2.2.0 | `film.html` 精剪 | 剪辑、`timeline.json` | 不造片内 3D；不代审→`comic-media-review` |
| [blender-mcp](blender-mcp/SKILL.md) | 1.3.0 | 白膜、3D、跟踪 | Blender、白膜、跟踪 | 95% 免碰；平面→`openfilm` |

## 治理铁律

- **统筹定**：改词→`jimeng-video-prompts`；剪辑→`openfilm`；审修→`comic-media-review`。
- **体积与禁全文加载**：新卡先登记，退役移[DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)；`SKILL.md ≤ 9,000 B`、子卡 `≤ 6,000 B`、整树 `≤ 28,000 B`；`任务记录/*`（`≤ 10,240 B`）与 `创作方法出处.md` 禁全文加载；未点名禁调 `dreamina-canvas-cli` / `xyq-*`；`moke` 交只读子代理。
