# 纸间剧场 Studio

面向**抖音 / 红果快节奏 AI 漫剧**的小说改编与成片工作区。各剧目数据、冻结快照与成片留在 `项目/<项目编号>/` 下；只取已定稿直接打开交付文件，位置未知时查对应任务记录或剧目首页。

| 要做的事 | 入口 |
| --- | --- |
| **新剧从零接入（拉库 5 分钟直接开拍）** | [新剧接入指南](docs/新剧接入指南.md)（含初始化、导小说、环境变量与 AI 接手话术） |
| 了解全局优先原则、五大硬红线与 SSOT 边界 | [根规则 AGENTS.md](AGENTS.md#成果优先原则) |
| 对照快节奏漫剧高留存编导标杆写稿 | [快节奏漫剧改编与提示词正反样板](工作室/资料来源/快节奏漫剧改编与提示词正反样板.md) |
| 衔接两个制作环节或了解完结收尾流程 | [制作工作流](工作室/制作工作流.md) · [《留一点海》历史双镜示例](工作室/示例/留一点海/分场与分镜.md) |
| 选用 9 个现役制作 Skill | [SKILL-INDEX 路由索引](.agents/skills/SKILL-INDEX.md) · [下方 Skill 索引](#制作-skill) |
| 查 CLI 命令、Topaz 重超分、`画布 刷新预览` 与 `BreezeBlue` 运维参数 | [工具与声画运维手册](docs/工具与声画运维手册.md) · [本地命令明细](工作室/入口/使用.md) |
| 查模型池、Google Flow、网页桥、`moke` MCP、避坑池与冻结卡 | [模型路由策略](配置/模型路由策略.md) · [工作室避坑池](工作室/避坑池.md) · [冻结卡片库](工作室/资料来源/知识库/冻结卡片库/README.md) |
| 找本机交付进度与历史归档（`.gitignore` 隔离，初始化新剧后生成） | [任务记录](任务记录/) · [归档记录](任务记录/历史归档/) |

## 制作 Skill

| 任务 | 入口 |
| --- | --- |
| 阅读小说、砍慢热前戏、去翻译腔，写分集或可表演分场剧本 | [comic-studio](.agents/skills/comic-studio/SKILL.md) |
| 设计新角色服装、换装、片内 3D UI、场景、道具与关键帧修图 | [comic-image-assets](.agents/skills/comic-image-assets/SKILL.md) |
| 为剧本设计 A/B 双轨与高燃分镜，或写 `Magi-2` / Seedance 自然导演段提示词 | [jimeng-video-prompts](.agents/skills/jimeng-video-prompts/SKILL.md) |
| 为已有对白定读法、配乐音效、声桥与 `BreezeBlue` 兜底 | [comic-audio](.agents/skills/comic-audio/SKILL.md) |
| 排期、预算核算与产出复盘 | [comic-production](.agents/skills/comic-production/SKILL.md) |
| 高清抽帧盲审图片、视频、声音与成片返修 | [comic-media-review](.agents/skills/comic-media-review/SKILL.md) |
| OpenFilm 剪辑、公播壳层叠层、字幕、`1080p` 导出与 `look --full` | [OpenFilm 剪辑 Skill](.agents/skills/openfilm/SKILL.md) |
| Blender 5.2 真三维离线道具与已拍空屏四点跟踪 | [blender-mcp](.agents/skills/blender-mcp/SKILL.md) |
| 查素材来源、授权与发布包合规 | [comic-rights-release](.agents/skills/comic-rights-release/SKILL.md) |

按需挑卡先查 [漫剧通用知识库总索引](工作室/资料来源/知识库/00_index.md) 并用 `编剧 备稿包 --挑卡 <卡号>` 提取，严禁全量塞入上下文；方法出处见 [创作方法出处](工作室/资料来源/创作方法出处.md)。

## 本地命令

本机使用 Node.js 24（零外部 npm 依赖，OpenFilm 叠层内置离线 Three.js，许可见 [three-js-LICENSE](工作室/资料来源/第三方许可/three-js-LICENSE.txt)）。

```powershell
node 工作室/入口/工作室.mjs --帮助
```

- 上下文与测试回归：`node --test "工作室/测试/*.test.mjs"`（含 [上下文审计](工作室/源码/上下文审计.mjs)）。
- 手点前四端同步门禁：`node 工作室/入口/工作室.mjs sync --check --项目 <编号>`（由 [同步检查.mjs](工作室/源码/同步检查.mjs) 调用 [verify_all_sync.mjs](工作室/源码/verify_all_sync.mjs) 与 [verify_newapivideo_preflight.mjs](工作室/源码/verify_newapivideo_preflight.mjs)）；退役口径见[校验脚本退役说明](工作室/资料来源/已退役/校验脚本退役说明.md)。
- 目录级 00 预览刷新：`node 工作室/入口/工作室.mjs 画布 刷新预览 --项目 <编号> [--演练]`（实现见 [画布预览.mjs](工作室/源码/画布预览.mjs)）。
- 红队文稿本地网页桥：`node 工作室/源码/红队网页桥/控制与调用.mjs status`（详见[使用说明](工作室/入口/使用.md#红队网页桥本地文稿盲审)）。
