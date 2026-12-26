# OpenFilm 剪辑交接与签发

正式起稿使用工作副本。导演确认剧情取舍后，将下例放入当前分集资产的 `data.editorialHandoff`。采用分集需在 `refs` 中引用当前采用的 `SC` 剧本版本。导演派生分集会输出 `<EP资产号>_剪辑交接.json`。历史工程缺少锁版或逐节拍证据时处于待核对状态。

```json
{
  "approvedBy": "导演",
  "script": {"assetId": "PJ001-SC-001", "version": "1.2.0", "sha256": "<冻结剧本 SHA-256>"},
  "publicOverlayDomains": ["live"],
  "beats": [{
    "beatId": "EP05-water-check",
    "scriptRef": "场1／溪水可饮",
    "fact": "田啸通过私域面板确认溪水可以饮用",
    "kind": "required",
    "shotIds": ["EP05-S00R"],
    "channels": ["picture"],
    "protectedSources": [{"channel": "picture", "sha256": "<已验收原片 SHA-256>", "windowSec": [2.5, 4.2]}]
  }]
}
```

`required` 锁定对应通道的批准原片和保护秒窗。`replaceable` 允许从采用镜头中选择另一种拍法。两者都要逐项兑现同一事实。`optional` 允许省略。`migrated` 需要 `migration.approvedBy`、`migration.targetEpisode` 和 `migration.continuity`；沿用制作规则中的必停问。

**留用旧片**时，在 `data.editorialHandoff.retainedShots` 逐镜填写 `{"seg":"EP06-S06A","sha256":"<留用原片 SHA-256>"}`。镜号用本集编号，每镜至少一个独立的 `required` 画面节拍，`shotIds` 只写该镜，`protectedSources` 锁定同一原片的哈希及保护秒窗。新拍清单 `data.shots` 保持原样，留用镜只参加后期核对。

分集的 `data.exempt_path` 指向项目内的留用豁免清单。保存分集版本时以同名附件冻结这份 JSON，原件与附件须逐字节一致。清单的 `retainedShots` 字符串列表与剪辑留用镜一一对应，可在镜号后用括号注明来源，如 `"EP06-S06A (EP5-S11A1 · 闭口窗)"`。无留用时省略交接中的 `retainedShots`。

剪辑人把派生文件中的 `editorialIdentity` 原样带进采用清单，再加入素材选择和 `beatBindings`。采用清单的 `clips` 沿用原有映射。每条绑定使用零基、右端不含的成片帧窗及原片的秒窗。一个长镜头可绑定多个独立节拍。

```json
{
  "beatId": "EP05-water-check",
  "clipId": "EP05-S00R",
  "channel": "picture",
  "aspect": "16:9",
  "sourceSha256": "<已验收原片 SHA-256>",
  "sourceWindowSec": [2.5, 4.2],
  "frames": [60, 101]
}
```

独立声音的 `clipId` 使用音频事件 ID，轨内同期声使用主镜 ID，画中切镜使用 `timeline.cutaways` 里填写的 ID。合约要求字幕时写 `channel: "subtitle"`、`cueId` 和 `text` 并绑定原片。镜头或切镜用了剪辑专用 ID 时，用 `adoptedShotId` 指回采用镜号。片段移动、修剪或换源后逐项重算绑定。主镜和画中切镜都要确认可用带。漏剪已有素材走 `6_edit_recover`。

```powershell
node 工作室/入口/工作室.mjs 后期 起稿 --项目 PJ001 --工程 交付/OpenFilm工程/EP05_工作副本 --分集资产 PJ001-EP-005 --采用清单 EP05_采用清单.json --档位 master
```

主镜填写 `pictureDomain`。每个 `live_hud` 弹幕条目填写 `commentId`，再在同一份 `timeline.json` 的 `comments` 里逐条登记 `commentId`、`text`、`textFrames` 和 `trigger: {beatId, frame, action, audience}`。其中 `audience` 取 `visible` 或 `heard`。取 `phase: "beforeReveal"` 时同时绑定 `revealBeatId` 和 `revealFrame`，并在相应弹幕上用 `end` 或结束镜头锚定最后可见帧。如果弹幕对应后续实景反应，在 `reactionWindows: [{shotId, frames}]` 中登记反应镜和实际帧窗。实景演播室须使用独立画域，私域信息须先通过镜头或声音传给观众才能作为触发事实。

有声弹幕还要填写 `voice: {disposition: "voiced", eventId, speaker, sourceSha256, allowedFrames}`；音频事件写同一 `commentId` 和 `speaker`，字卡填写 `voiceVip: true` 和同名 `user`。跨镜声桥登记 `bridge: {sameAction: true, shotIds, evidence}`。独听或混音失败时，保留文字和 `commentId`，移除声轨并登记 `voice: {disposition: "text-only", reason, reviewedBy}`。原因取 `dry-failed` 或 `mix-failed`。

剪辑就绪后先运行 `后期 送审台` 推送进 OpenFilm Studio 供主创预览或微调；获主创确认满意后运行 `后期 渲染 --档位 master --工作台已确认` 先生成可看片的候选双母版。独立只读看片人先静音复述因果，再拆独立 WAV 听表演和尾音，最后在 1× 看前后镜并对照已采用剧本，输出结构化回执；由剪辑统筹原样落盘至工程根目录 `final_review.json`（唯一工作真源；正式出片时管线自动在 `exports/final_review.json` 生成带 `rootSha256` 的发布归档副本，切勿手放 `exports/`）。示例中的哈希从该轮候选报告读取。

```json
{
  "reviewedBy": "独立看片人",
  "reviewedAt": "2026-12-11T10:00:00+08:00",
  "verdict": "PASS",
  "handoffSha256": "<候选剪辑交接 digest>",
  "masters": {
    "cleanMaster": {"sha256": "<该轮纯净母版 SHA-256>"},
    "subMaster": {"sha256": "<该轮字幕母版 SHA-256>"}
  },
  "passes": {"silentStory": true, "isolatedAudio": true, "continuousPlayback": true},
  "beats": [{
    "beatId": "EP05-water-check",
    "verdict": "PASS",
    "windows": [{"channel": "picture", "frames": [60, 101]}],
    "evidence": "扫描卡清楚出现，田啸确认水质后转向枯竹"
  }],
  "comments": []
}
```

每条弹幕回执包含 `commentId`、`verdict`、`textFrames`、`evidence`。有实景反应的项附上已核对的 `reactionWindows`。有声项加 `voiceFrames`、`dryAudio: "PASS"`、`mixedAudio: "PASS"`。转纯字的项回填 `disposition` 和相同的 `reason`。

提交终审回执后重跑母版渲染。另由签发人提交含 `signedBy`、`signedAt`、`files: [{file, sha256}]` 的签发单，`file` 使用相对项目根目录的成片路径。发布核验核对两份母版、当前剪辑工程、同一轮编码的技术记录和独立终审回执。签发与终审由不同人员完成。

正剧签发单另记集号 `episode`、成片版本 `version` 和实测秒数 `durationSec`。主创确认定稿归档后按[正剧定稿封存](../工作室/入口/使用.md#正剧定稿封存)保存历史清单。日常查档走 `质检 封存核验`，重新发布仍按上面的流程执行。

```powershell
node 工作室/入口/工作室.mjs 质检 发布核验 --项目 PJ001 --工程 交付/OpenFilm工程/EP05_工作副本 --签发单 交付/EP05_发布签发单.json
```

`signed_for_release` 表示签发通过（项目配 `approvedMaxDurationSec` 时一并核验成片时长与 `durationWaivers` 豁免表）；取得签发结论后，须作为收尾必跑步骤把该集成片采用版本、实测秒数及签发单哈希回写进 `项目数据库.sqlite`。省略签发单时，`passed` 表示技术核验通过。

## Studio 编辑与正式出片能力

| 编辑 | 正式出片的回读范围 |
| --- | --- |
| 轨道开关 | 编译保留 `locked` 轨原文和关联文件；`timeline.json` 未变更的升级重编译同步保留桌面手调的片段起点、裁点、速度、静音与音量。`hidden` 停画停声，`muted` 停声，片段 `disabled` 跳过该片段。关闭产生的空窗由成片门禁检查。 |
| `<audio>` 与视频同期声 | 读取入出点、速度、静音与音量。片段 `fade` 以秒计。`volume` 曲线的坐标是片源秒数，支持线性与 `ease-in`、`ease-out`、`ease-in-out`。OpenFilm 0.5.5 的独立音频轨需要正播。 |
| 主画 `<video>` | 同步裁点与原声。简单倒放可以回读，与撞击、叠化或对白错位冲突时阻断。跨帧重排需回 `timeline.json` 重算字幕和锚点。手改的视频定位、复杂 CSS 或冲击切片与计划不一致时阻断。 |
| 切镜 `<video>` | 支持位于主画上方、页面层下方的切镜，原声音量随轨道开关。叠层视频透明淡变或混排到页面层上方时阻断。 |
| 叠层 `<iframe>` 和 `<img>` | 走 OpenFilm 透明层渲染。页面的有效时间窗、`overrides`、样式和依赖进入缓存身份。叠层落到主画层下方时阻断。 |

正式母版入口使用 OpenFilm 预检和透明层渲染，再用 FFmpeg 合成双母版。独立技术核验与看片回执都绑定该次实际编码结果。Studio 工程技能的发现与可用是两个步骤，在实际工作副本的 Studio 项目技能里确认内容并授权，移动工程或技能改版后重新确认。
