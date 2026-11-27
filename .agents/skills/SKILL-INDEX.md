---
name: skill-index
version: "1.1.0"
description: 工作室 9 个现役制作 Skill 的唯一路由索引、触发/排除规则、统筹仲裁与上下文治理入口。
---

# 制作 Skill 路由索引（SKILL-INDEX）

本页登记 `.agents/skills/` 全部现役 Skill。**加载清单**：任务开头须标明加载的 Skill 与版本、已加载 `references/` 及未加载项。

## 9 个现役 Skill 路由表

| Skill | 版本 | 负责 | 触发词 | 排除与转交 | 按需参考 |
| --- | --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 1.2.0 | 小说分析、改编分集、剧本与返修 | 原文分析、分集、大纲、改编、剧本、对白、续写 | 不写提示词/机位（转 `jimeng-video-prompts`）；不定妆（转 `comic-image-assets`）；不剪片（转 `openfilm`） | `references/取材与规划.md`、`references/GPT-6.2可视化剧本.md`、`assets/分场剧本.md` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 1.2.0 | 服化道定妆换装、四视图、场景道具、UI/HUD、关键帧修图 | 定妆、换装、四视图、补视角、UI、HUD、包装、关键帧、生图 | 不排视频运镜（转 `jimeng-video-prompts`）；不验收归因（转 `comic-media-review`） | `references/角色服化道设计.md`、`references/参考选择与阶段连续.md`、`references/转绘多视图与拼板.md`、`references/生图纹理与局部返修.md`、`references/场景与关键帧.md`、`assets/定妆与局部编辑.md` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 1.2.0 | 机位调度、声画、即梦/Seedance 提示词、槽位绑定、预算读回 | 分镜、镜头、视频提示词、即梦、Seedance、`{{ref}}`、提示词预算、SHOT | 不拼片导出（转 `openfilm`）；不定静态美术（转 `comic-image-assets`）；不审片（转 `comic-media-review`） | `references/场面调度与声画.md`、`references/输入与参考选择.md`、`references/改稿与送前核对.md`、`references/节点读回与交接核对.md`、`references/体积核对与回片反查.md`、`references/提示词预算表.md` |
| [comic-audio](comic-audio/SKILL.md) | 1.2.0 | 声线定调、配音读法、配乐音效、声桥、混音与取用表 | 配音、声线、读法、配乐、BGM、音效、声桥、混音、响度 | 不改 `film.html`/导出（转 `openfilm`）；不核版权（转 `comic-rights-release`） | `assets/剪辑取用表.md` |
| [comic-production](comic-production/SKILL.md) | 1.1.0 | 排期、生成预算核算、复盘与待办清理 | 排期、工期、费用预算、成本、核算、复盘 | 不做创作设计；不查权（转 `comic-rights-release`） | `references/复盘.md` |
| [comic-media-review](comic-media-review/SKILL.md) | 1.2.0 | 审看图文音视成片、定穿帮修法与复查时窗 | 审片、质检、验收、回看、定妆检查、返修、复查 | 不改时间线（转 `openfilm`）；不改剧本（转 `comic-studio`）；不查权（转 `comic-rights-release`） | 无 |
| [comic-rights-release](comic-rights-release/SKILL.md) | 1.1.0 | 查原著/素材/字体授权与发布清单 | 查版权、授权、来源、许可、CC0、合规、发布包、署名 | 不改稿导出；不记制片账（转 `comic-production`） | 无 |
| [openfilm](openfilm/SKILL.md) | 1.2.0 | `film.html` 剪辑拼片、叠层字幕、`720p`、`-14 LUFS`、`look --full`、`99 总台` | 剪辑、拼片、时间线、`film.html`、OpenFilm、字幕、`720p`、`look --full`、`-14 LUFS` | 禁加载 `DO-NOT-LOAD`；不代未出片分镜（转 `jimeng-video-prompts`）；不代审片（转 `comic-media-review`） | 无（CLI 核参：`openfilm skill film` / `media`） |
| [blender-mcp](blender-mcp/SKILL.md) | 1.0.0 | Blender 5.2 MCP 控制、3D HUD 扫描线光效图层与 Cycles HIP 渲染测试 | Blender、MCP、3D HUD、HIP 渲染、扫描线测试 | 不改剧本（转 `comic-studio`）；不代 OpenFilm 剪辑（转 `openfilm`）；不代定妆/平面审片 | 无 |

## 统筹仲裁规则

- **分镜（`jimeng-video-prompts`）、剪辑（`openfilm`）、审片（`comic-media-review`）抢活时由统筹定**：
  1. 未出片或改机位/提示词/绑参 → `jimeng-video-prompts`；
  2. 已有回片、排 `film.html`/叠层/字幕/混音导出 → `openfilm`；
  3. 对图文音视判通过与否、定缺陷时窗与复查 → `comic-media-review`。
- 多岗串联由统筹定交接与停点，不并改同一交付物。

## 上下文治理硬规则

1. **先登记再用**：新 Skill 须先在本页登记触发词与排除项，否则禁止加载。
2. **退役隔离**：退役 Skill 移出 `.agents/skills/`、改名 `DO-NOT-LOAD` 且 `allow_implicit_invocation: false`（原 `comic-capcut-post` 见 [DO-NOT-LOAD](../../工作室/资料来源/已退役/DO-NOT-LOAD/SKILL.md)）。
3. **体积上限**：`SKILL.md` ≤ **9,000 B**，`references/*.md` ≤ **6,000 B**，`.agents/skills/` 总量 ≤ **80 KB（80,000 B）**。
4. **禁全文加载**：`任务记录/*`、`工作室/资料来源/创作方法出处.md` 等大文件严禁全文加载，仅按章节读取。
