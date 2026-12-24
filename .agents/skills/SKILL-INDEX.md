---
name: skill-index
version: "4.2.0"
description: 5 个渐进式披露核心制作 Skill 路由索引、强制分支触发与上下文治理。
---

# 制作 Skill 路由索引（三层渐进式披露）

单岗直进决策树，按需读 `references/` 或 `assets/`。仅路由审计、排查版本或主创要求时列**加载清单**（实际已载技能及版本）。

| Skill | 版本 | 职责 | 触发词 | 排除与转交 |
| --- | --- | --- | --- | --- |
| [comic-studio](comic-studio/SKILL.md) | 4.1.4 | 小说改编、单集因果链卡、删必补桥、对白脱水与纯戏剧分场 | 分集改编、分场写作、对白改稿 | 禁写镜号与焦距→`jimeng-video-prompts`；不出定妆图→`comic-image-assets` |
| [comic-image-assets](comic-image-assets/SKILL.md) | 4.1.5 | 以图锁风、四视图定妆、场景道具与搏杀首尾帧对 | 定妆出图、换装修图、片内 UI 设计、首尾帧制图 | 不排视频运镜→`jimeng-video-prompts`；不签收成片→`comic-media-review` |
| [jimeng-video-prompts](jimeng-video-prompts/SKILL.md) | 4.2.0 | 文戏视点与反应、攻防调度、景别运镜、动作接续与奇观 | 导演分镜、视频出词、`HappyWan`/`Seedance` 镜头编排 | 不做后期混音导出→`openfilm`；不画静态母版→`comic-image-assets` |
| [openfilm](openfilm/SKILL.md) | 4.1.1 | 原声保护、`BreezeBlue` 补音、搏杀缝合精剪与母版导出 | 剪辑补音、混音、修改 `timeline.json`、导出成片 | 不伪造片内 3D 交互；不替代独立终审→`comic-media-review` |
| [comic-media-review](comic-media-review/SKILL.md) | 4.1.4 | 三遍隔离盲审、多模态一票否决与六档最小代价返修 | 静帧复审、媒体盲审、回片验收、成片返修定级 | 不直接改剪辑轨→`openfilm`；不直接改剧本→`comic-studio` |

## 渐进式披露与治理铁律

- **跨岗分歧由统筹定**　视频词归导演，剪辑混音与平面壳层归剪辑，盲审否决与定档归审片。制片四态、积分熔断、溯源与 `质检 发布核验` 查[运维手册](../../docs/工具与声画运维手册.md#制片统筹溯源与发布核验)。
- **强制分支触发**　角色、配角、群像出图或返修走 `comic-image-assets` 无字锚点锁风。打斗先由 `jimeng-video-prompts` 安排攻防、接点和参考模式。明确选 `刚体接触` 时，制图和写词同核 `KF_START` + `KF_END`。
- **体积预算与外设隔离**：新 Skill 必先登记本表；`AGENTS.md ≤ 5,000 B`、单份 `SKILL.md ≤ 6,500 B`、单份 `reference ≤ 6,500 B`、单份 `asset ≤ 5,500 B`、`.agents/skills/` 整树 `≤ 55,000 B`；`任务记录/*`（`≤ 10,240 B`）与 `创作方法出处.md` 禁全文加载；未获用户点名严禁调用外部全局 `dreamina-canvas-cli` 与 `xyq-*`；网页盲审提示词模板与 `moke` 沙盒细则见[模型路由策略](../../配置/模型路由策略.md)，Blender 极简白模定轴见[运维手册](../../docs/工具与声画运维手册.md#blender-白膜与三维跟踪)。
