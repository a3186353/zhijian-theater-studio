---
name: blender-mcp
version: "1.1.0"
description: 控制本地 Blender 5.2 执行极低频真三维道具、空屏四点跟踪与 Cycles HIP 渲染。
---

# Blender MCP 制作与渲染

- **范围**：仅用于极低频真三维道具、空屏四点跟踪或 Cycles HIP 渲染；片内 3D 全息直喂成品图交视频模型，镜头平面壳层走 `openfilm`。
- **安全与显存锁**：`mcp_config.json` 默认禁用并开 `--lite`。启用后：① 仅写测试或新集资产目录，禁写 `项目/IP004/`；② `execute_blender_code` 禁用 `os`/`subprocess`/`socket`/`urllib`/`http`；③ 共用 `工作室/缓存/.gpu-render.lock` 防抢显存。
- **操作**：先 `get_scene_info`/`scene_query` 探查再建模；透明叠层出 `film_transparent` + `RGBA` PNG。
