---
name: blender-mcp
version: "1.0.1"
description: 通过 blender-mcp-ultra 控制本地 Blender 5.2.1 LTS 执行极低频真三维离线道具、已拍空屏四点跟踪抢救与 Cycles HIP 渲染测试。
---

# Blender MCP 制作与渲染

- **适用范围**：需要极低频真三维离线道具资产、已拍空屏四点平面跟踪抢救或 Cycles HIP（RX 7900 XTX）实渲样张时使用；常规片内 3D 全息面板交视频模型带字直出，镜头平面公播壳子与时间线剪辑走 `openfilm`，不替代 `comic-studio` 剧本或 `jimeng-video-prompts` 提示词。
- **按需启用与省上下文**：全局 `~/.gemini/config/mcp_config.json` 默认保持 `"disabled": true` 且 `"args": ["--lite"]`（仅加载 26 个核心工具）。启用后若需其余注册表工具，用 `tools_search` 按关键词检索并用 `tool_execute` 调用，勿将全量工具表写入文档。
- **连接前提**：打开 Blender 5.2.1 LTS，确认 N 面板 `MCP` 标签页为 `Connected`（`localhost:9876`，扩展 `blender-mcp-ultra`）；Antigravity 启用 `blender` MCP 后通过 `blender-mcp-server.exe --lite` 连接。
- **执行顺序**：先调 `get_scene_info` / `scene_query` 探查场景，再用核心工具建物体/材质/灯光/相机，复杂程序化节点或三维/空屏追踪资产构建用 `execute_blender_code`；渲染前核对 `CYCLES` + `HIP`（RX 7900 XTX）。
- **透明叠层与交付**：导出透明叠层单帧用 `film_transparent` + `RGBA` PNG；实验文件放在测试目录，不污染正式剧集与 OpenFilm 工程。
