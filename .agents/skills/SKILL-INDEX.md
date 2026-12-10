---
name: skill-index
version: "4.0.0"
description: 5 个渐进式披露核心制作 Skill 路由索引、强制分支触发与上下文治理。
---

# 制作 Skill 路由索引（三层渐进式披露）

**加载清单**：多岗协同或审计时在任务开头列出已载 Skill 与版本号；单岗创作直进对应 Skill 决策树，仅在命中分支条件时按需展开该分支下的 `references/` 或 `assets/` 子卡。

| Skill | 版本 | 职责 | 触发词 | 排除与转交 |
| --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 4.0.0 | 小说改编、`0–5s` 涉险钩子、对白脱水与纯戏剧分场 | 原文、分集、改编、剧本、台词 | 禁写镜号与焦距→`jimeng-video-prompts`；不出定妆图→`comic-image-assets` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 4.0.0 | 以图锁风、四视图定妆、场景道具与搏杀首尾帧对 | 定妆、画风锚点、换装、UI、首尾帧 | 不排视频运镜→`jimeng-video-prompts`；不签收成片→`comic-media-review` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 4.0.0 | 导演调度、`45s` 整场多镜与局部手术刀、长短针搏杀与超现实奇观 | 分镜、调度、提示词、`HappyWan`、`Seedance` | 不做后期混音导出→`openfilm`；不画静态母版→`comic-image-assets` |
| [openfilm](openfilm/SKILL.md) | 4.0.0 | 原声保护、`BreezeBlue` 补音、搏杀缝合精剪与母版导出 | 配音、声线、BGM、剪辑、`timeline.json` | 不伪造片内 3D 交互；不替代独立终审→`comic-media-review` |
| [comic-media-review](comic-media-review/SKILL.md) | 4.0.0 | 三遍隔离盲审、多模态一票否决与六档最小代价返修 | 审片、盲审、质检、回看、返修 | 不直接改剪辑轨→`openfilm`；不直接改剧本→`comic-studio` |

## 渐进式披露与治理铁律

- **统筹定**：分镜、剪辑与审片跨岗抢活由统筹定边界——改视频词归 `jimeng-video-prompts`，剪辑混音与平面壳层归 `openfilm`，盲审否决与定档归 `comic-media-review`；制片四态流转、积分熔断、溯源与 `质检 发布核验` 统一归口[工具与声画运维手册](../../docs/工具与声画运维手册.md#制片统筹溯源与发布核验)。
- **强制分支触发**：① 凡生成或返修角色、配角、群像图，必须触发 `comic-image-assets` 的**「以图锁风」无字锚点过炉**；② 凡涉及冷热兵器拼杀、异兽猎杀或刚体破坏，必须触发 `comic-image-assets` 的**首尾帧双锁对（`KF_START` + `KF_END`）**与 `jimeng-video-prompts` 的**长镜走位 + `3–5s` 首尾帧重击缝合**。
- **体积预算与外设隔离**：新 Skill 必先登记本表；单份 `SKILL.md ≤ 6,500 B`、单份 `reference/asset ≤ 6,500 B`、`.agents/skills/` 整树 `≤ 55,000 B`；`任务记录/*`（`≤ 10,240 B`）与 `创作方法出处.md` 禁全文加载；未获用户点名严禁调用外部全局 `dreamina-canvas-cli` 与 `xyq-*`；网页盲审提示词模板与 `moke` 沙盒细则见[模型路由策略](../../配置/模型路由策略.md)，Blender 极简白模定轴见[运维手册](../../docs/工具与声画运维手册.md#blender-白膜与三维跟踪)。
