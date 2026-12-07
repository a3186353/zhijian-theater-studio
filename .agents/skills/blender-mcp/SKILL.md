---
name: blender-mcp
version: "1.2.2"
description: 控制本地 Blender 5.2 执行极低频真三维道具、空屏四点跟踪、极简几何白膜垫图与 Cycles HIP 渲染。
---

# Blender MCP 制作与渲染

- **适用边界（日常 `95%` 免碰 3D）**：仅用于极低频真三维离线道具、空屏四点跟踪、Cycles HIP 渲染，或**全季极个别多人复杂跑位大场面**快速摆极简几何方块白膜（Blocking）截透视底图垫给生图模型锁机位。片内 3D 全息直喂成品图交视频模型，镜头平面壳层走 `openfilm`。
- **安全与显存锁**：`mcp_config.json` 以 `--lite` 精简模式接入，仅按需调用。调用时：① 仅写测试或新集资产目录，禁写受保护项目目录（`项目/<编号>/`）；② `execute_blender_code` 禁用 `os`/`subprocess`/`socket`/`urllib`/`http`；③ 共用 `工作室/缓存/.gpu-render.lock` 防抢显存。
- **操作**：先 `get_scene_info`/`scene_query` 探查再建模；透明叠层出 `film_transparent` + `RGBA` PNG。
