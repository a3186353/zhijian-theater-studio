# 纸间剧场 Studio

小说改编与 AI 漫剧制作工作区。需要创作或修改时，从对应任务进入。只取一份已定稿，直接打开交付文件；位置未知时查该任务原记录。

| 要做的事 | 入口 |
| --- | --- |
| 确定任务何时直接执行、何时完成，以及正式资产如何采用 | [根规则 · 成果优先原则](AGENTS.md#成果优先原则) |
| 衔接两个制作环节或安排整段制作 | [制作工作流](工作室/制作工作流.md) · [《留一点海》双镜交付示例](工作室/示例/留一点海/分场与分镜.md) |
| 选用某一制作能力 | [SKILL-INDEX 路由索引](.agents/skills/SKILL-INDEX.md) · [下方 Skill 索引](#制作-skill) |
| 查看 Orca 四岗分工、动态模型路由、避坑池与跨赛道冻结卡 | [模型路由策略](配置/模型路由策略.md) · [工作室避坑池](工作室/避坑池.md) · [冻结卡片库](工作室/资料来源/知识库/冻结卡片库/README.md) |
| 运行项目、原文、资产和离线编译命令 | [本地命令](#本地命令) |
| 找任务的交付、返修进展和验证结论 | [任务记录](任务记录/) · [归档记录与回退补丁](任务记录/历史归档/) · 工作室建设沿革见[首轮公共底座](任务记录/历史归档/2026-11-20_公共底座首轮建设.md) · [第二轮创作升级](任务记录/历史归档/2026-11-20_第二轮专业创作升级.md) · [第三轮工作流贯通及服化道补充](任务记录/2026-11-20_第三轮通用制作链.md) |

实施类任务直接交付修改后的 Skill、源码或配置，原任务记录链接到实物。各剧目在 `项目/<项目编号>/` 下独立运行，正式成片与 OpenFilm 工程在该剧目的 `交付/` 下。创作稿件的交付位置由任务记录指明。

## 制作 Skill

| 任务 | 入口 |
| --- | --- |
| 阅读小说、确定改编取舍，写分集或可表演的分场剧本 | [comic-studio](.agents/skills/comic-studio/SKILL.md) |
| 设计新角色服装、换装、剧内 UI/HUD 与节目包装，制作场景、道具、关键帧或局部修图 | [comic-image-assets](.agents/skills/comic-image-assets/SKILL.md) |
| 为剧本设计 A/B 双轨机位、调度与分镜，或将已定分镜写成 Magi-2 / Seedance 视频提示词 | [jimeng-video-prompts](.agents/skills/jimeng-video-prompts/SKILL.md) |
| 为已有对白定读法和声线，安排音乐、音效或调整混音 | [comic-audio](.agents/skills/comic-audio/SKILL.md) |
| 排期、成本和有实际数据的制作复盘 | [comic-production](.agents/skills/comic-production/SKILL.md) |
| 核看已有画面、动作、声音和返修结果 | [comic-media-review](.agents/skills/comic-media-review/SKILL.md) |
| OpenFilm 剪辑、时间线、字幕和成片交接 | [OpenFilm 剪辑 Skill](.agents/skills/openfilm/SKILL.md) |
| Blender 5.2 真三维离线道具、已拍空屏四点跟踪抢救与 Cycles HIP 渲染 | [blender-mcp](.agents/skills/blender-mcp/SKILL.md) |
| 查某项素材的使用范围或发布条件 | [comic-rights-release](.agents/skills/comic-rights-release/SKILL.md) |

以上为工作区文件入口。专业参考与模板从相应 Skill 按需打开。写后续新剧集分场或改分镜时，按需先查外置[漫剧通用知识库总索引（43 卡）](工作室/资料来源/知识库/00_index.md)。维护或分发改编资料时可查[创作方法出处](工作室/资料来源/创作方法出处.md)。

## 本地命令

本机使用 Node.js 24，Node 端 CLI 只依赖内置模块无需 `npm install`（OpenFilm 浏览器 HUD 叠层内置离线 Three.js，许可见 [three-js-LICENSE](工作室/资料来源/第三方许可/three-js-LICENSE.txt)）。在本目录的 PowerShell 中运行

```powershell
node 工作室/入口/工作室.mjs --帮助
```

[命令与请求样例](工作室/入口/使用.md)包含原文分章、备稿包、版本采用、手点门禁与自动化后期管线的用法。操作 Toonflow 画布时，按[交给 Toonflow 工作区](工作室/入口/使用.md#交给-toonflow-工作区)执行写前哈希校验与 `sync --check` 门禁。每部作品的数据与输出留在所属项目。

- 上下文与测试回归：`node --test "工作室/测试/*.test.mjs"`（含 [上下文审计](工作室/源码/上下文审计.mjs) 与分段预算测试）。
- 四端同步与手点前门禁：`node 工作室/入口/工作室.mjs sync --check --项目 <编号>`（即 `studio sync --check`，由 [同步检查.mjs](工作室/源码/同步检查.mjs) 调用参数化现役引擎 [verify_all_sync.mjs](工作室/源码/verify_all_sync.mjs) 与 [verify_newapivideo_preflight.mjs](工作室/源码/verify_newapivideo_preflight.mjs)）；早期 `brain/scratch` 一次性草稿及 IP004 2.0.0 批次快照脚本 `verify_all_final` 退役口径见[校验脚本退役说明](工作室/资料来源/已退役/校验脚本退役说明.md)。
- 红队文稿本地网页桥：`node 工作室/源码/红队网页桥/控制与调用.mjs status`（详见[使用说明](工作室/入口/使用.md#红队网页桥本地文稿盲审)与[模型路由策略](配置/模型路由策略.md#六红队文稿网页扩展桥接经授权本地-dom-桥非-flow-积分)）。
