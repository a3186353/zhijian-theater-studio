---
name: comic-production
version: "1.4.0"
description: 漫剧排期、多端真源对齐、算力积分上界与每有效秒成本复盘。
---

# 制片统筹与算力成本

按[制片成本台账](../../../工作室/模板/单集制片状态与成本台账.md)倒排阻断依赖与对齐状态：

- **真源同步**：切版或回片即同步 `SQLite + 冻结快照`、`README.md`、`STATE`（仅已定稿集）与 `oiioii_drafts_result.json`；完结单迁 `历史归档/`，保 `studio sync --check` 零阻断。
- **积分熔断**：开拍核 `余额 - (在途 + 上界)`（OiiOii 按秒、Toonflow 按条）；B 轨连崩 `2` 次停抽转降维/局修，按[复盘](references/复盘.md)算每有效秒成本。
