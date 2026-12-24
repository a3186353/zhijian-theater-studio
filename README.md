# 纸间剧场 Studio

面向**快节奏 AI 漫剧**的小说改编与成片工作区。各剧目数据、冻结快照与成片留在 `项目/<项目编号>/` 下。

| 要做的事 | 入口 |
| --- | --- |
| **新剧从零接入（初始化与导小说）** | [新剧接入指南](docs/新剧接入指南.md) |
| 全局边界、必停问（带桥两案）与单集重构门禁 | [根规则 AGENTS.md](AGENTS.md#硬红线与真源门禁) |
| 选用 5 个渐进式披露核心制作 Skill | [SKILL-INDEX 路由索引](.agents/skills/SKILL-INDEX.md) |
| 按交付物串联工序与完结收尾 | [制作工作流](工作室/制作工作流.md)（早期存储示例见 [《留一点海》](工作室/示例/留一点海/分场与分镜.md)） |
| 对照快节奏漫剧改编与生图样板 | [正反样板库](工作室/资料来源/快节奏漫剧改编与提示词正反样板.md) · [生图实战模板库](工作室/资料来源/角色与场景生图实战模板.md) |
| 查命令参数 | `node 工作室/入口/工作室.mjs <命令> <动作> --帮助`（配 npm bin 后可用 `studio`） · [示例](工作室/入口/使用.md) |
| 查超分、Blender 兜底、`BreezeBlue` 与声场参数 | [工具与声画运维手册](docs/工具与声画运维手册.md) · [1080p 超分规范](docs/1080p-upscale-spec.md) |
| 查模型路由、网页盲审三件套、避坑池与知识库 | [模型路由策略](配置/模型路由策略.md) · [工作室避坑池](工作室/避坑池.md) · [知识库索引](工作室/资料来源/知识库/00_index.md) |

## 本地运行与环境依赖

根仓库工作流要求 **Node.js `>= 24`**（根仓 CLI 零外部 npm 依赖，OpenFilm 叠层内置离线 Three.js，许可见 [three-js-LICENSE](工作室/资料来源/第三方许可/three-js-LICENSE.txt)；目录下的 `studio-workbench/` 为独立子工作台仓库，拥有独立的 `package.json` 与测试链）。全部制作命令见 [本地命令明细](工作室/入口/使用.md)：

```powershell
node 工作室/入口/工作室.mjs 环境自检
node 工作室/入口/工作室.mjs --帮助
npm run test:fast
npm test
```

| 外部工具 / 依赖项 | 是否必需 | 对应环境变量与说明 |
| --- | --- | --- |
| `ffmpeg` / `ffprobe` | 后期渲染与媒体质检必需 | `OPENFILM_FFMPEG_DIR`（未设置时优先读 OpenFilm 运行时或系统 `PATH`） |
| `OpenFilm CLI` (`openfilm@0.5.5`) | 送审台、编译与 `look` 质检必需 | `OPENFILM_PKG_SPEC`（经 Node 同目录 `npx-cli.js` 调起） |
| `Topaz Video AI` | 可选（仅 `720p` 片段超分 `1080p` 用） | `TOPAZ_FFMPEG`、`TOPAZ_MODELS_DIR`（全 `1080p` 原生集无需调用） |
| `@oiioii/cli` | 可选（推送 OiiOii 短段空草稿用） | `OIIOII_CLI_JS`、`OIIOII_WORKSPACE_NAME` |
| [纸间剧场工作台](工作室/入口/使用.md#交给纸间剧场工作台兼容-toonflow工作区) | 本地画布与 MCP（`studio-workbench`） | 旧 Toonflow 桌面端仅应急回退（`TOONFLOW_INSTALL_ROOT`），`TOONFLOW_NEWAPI_PROVIDER` 供离线预检 |
| `Blender 5.2+` | 可选（极复杂多人三维调度白膜兜底用） | 按需手动或脚本出白膜参考帧，详见运维手册 |
