# OpenFilm 剪辑交接与签发

只在工作副本剪。分集 `refs` 引用唯一采用的 `SC`，有返修小稿时用 `fullScript` 锁整集。导演只确认不能剪丢的事实与例外，冻结在 `data.editorialHandoff`，不重抄拍摄表。无批准节拍或稿件漂移只给待核候选。

```json
{
  "approvedBy": "导演",
  "script": {"assetId": "PJ001-SC-001", "version": "1.2.0", "sha256": "<冻结剧本 SHA-256>"},
  "publicOverlayDomains": ["live"],
  "beats": [{
    "beatId": "EP05-key",
    "scriptRef": "场1／换钥匙",
    "fact": "观众看清对方调换了钥匙",
    "kind": "required",
    "shotIds": ["EP05-S00R"],
    "channels": ["picture"],
    "protectedSources": [{"channel": "picture", "sha256": "<已验收原片 SHA-256>", "windowSec": [2.5, 4.2]}]
  }]
}
```

`required` 锁定对应通道的批准原片和保护秒窗。`replaceable` 允许从采用镜头中选择另一种拍法。两者都要逐项兑现同一事实。`optional` 允许省略。`migrated` 需要 `migration.approvedBy`、`migration.targetEpisode` 和 `migration.continuity`；沿用制作规则中的必停问。

**整镜沿用旧版登记方式**。`data.editorialHandoff.retainedShots` 可填 `{"seg":"EP06-S06A","sha256":"<留用原片 SHA-256>"}`。每镜至少一个独立的 `required` 画面节拍，锁同一原片与保护秒窗。只参加后期核对。

分集的 `data.exempt_path` 指向项目内的留用豁免清单。保存分集版本时以同名附件冻结这份 JSON，原件与附件须逐字节一致。清单的 `retainedShots` 字符串列表与剪辑留用镜一一对应，可在镜号后用括号注明来源，如 `"EP06-S06A (EP5-S11A1 · 闭口窗)"`。无留用时省略交接中的 `retainedShots`。

**同镜多条、旧头接新尾**。先运行 `node 工作室/入口/工作室.mjs 后期 取段 --项目 PJ001 --集 EP05 --json`，取结果对象，保留 `editorialIdentity`。旧片 `retainedClips[].frames` 须声明 `frameConvention` 为 `inclusive` 或 `halfOpen`，旧单明确“帧段含首尾”也可转换。已回片、已回上游或 `selectedTakes` 可自带 `seg`、`file` 或 `source` 和 `sourceFrames:[[0,48]]`。核实摘要后列成 `candidates`，只供选条。

补 `fps` 及按播放顺序的 `frameCuts`，也可在采用版交接中已给出，起稿直接用 `--分集资产`。每段用项目相对路径、实际 SHA-256 和从零起的左闭右开源帧。同一镜号可重复。

**关键声拍即使原声随画也要显式填写 `sound`。** `required` 或 `replaceable` 的声音落点须在 `sound` 内填 `frames`，实听后填 `heardFrames`、`heardBy`、`heardSha256`。声画同长可直接沿用画面帧窗，实听窗须覆盖保护声窗，换条重核。只有不承担关键声拍的随画原声才可省略 `sound`，纯过画填 `"mute"`。跨画面只调时间线 `atFrame`，同轨禁叠句。下例保声 52 帧、画面先切，下一段给尾字留 4 帧。

```json
{"fps":24,"frameCuts":[
  {"seg":"EP05-S01","source":{"path":"回片/甲.mp4","sha256":"<甲摘要>"},"frames":[0,48],
   "sound":{"frames":[0,52],"heardFrames":[2,52],"heardBy":"<实听者>","heardSha256":"<甲摘要>","atFrame":0,"track":"main"}},
  {"seg":"EP05-S02","source":{"path":"回片/乙.mp4","sha256":"<乙摘要>"},"frames":[10,34],"sound":"mute"}
]}
```

声音与画面按批准的原片和保护窗自动定位，必要时只补字幕等例外。原有 `clips` 映射仍支持 `beatBindings`，例如下面这条画面落点。

```json
{
  "beatId": "EP05-key",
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

## 从看片到签发

1. 在 OpenFilm 先绕开坏段、保好画和原声。确实救不回来再列局部返修，平台实选编辑源和授权都要另核。用 `后期 送审台` 回看实际工程。主创确认当前剪法后才可用 `后期 渲染 --档位 master --工作台已确认`。改裁点、音量、字幕、叠层或素材后重新看相应内容。
2. `pending_review` 时只给独立只读审者 `review_first.json` 指向的双片与 WAV。先静音看、独听、1× 连播，记下哪里看懂和哪里跟丢。再交 `review_compare.json` 和采用稿。沿用底单带出的批号、材料摘要、帧窗和节拍，不照抄通过样例。

3. 用实际宿主凭证填写 `modelRoute` 和 `modelVerified`，按[模型路由](../配置/模型路由策略.md)核真实声画输入与隔离。未听、材料变动或证据不全均不签。主创或剪辑人将独立回执原样存为工程根 `final_review.json`，归档副本由程序生成。

每条弹幕回执包含 `commentId`、`verdict`、`textFrames`、`evidence`。有实景反应的项附上已核对的 `reactionWindows`。有声项加 `voiceFrames`、`dryAudio: "PASS"`、`mixedAudio: "PASS"`。转纯字的项回填 `disposition` 和相同的 `reason`。

重跑母版渲染。签发人另交 `signedBy`、`signedAt`、`files:[{file,sha256}]`，列两份 MP4 的项目相对路径。用同批技术、实物、首看与独立终审核验，签发人与终审者分开。来源缺口看 `素材来源.pending`，同一摘要只补一次 `{sha256,source,evidence}`，放项目 `配置/素材来源.json` 数组或签发单 `sourceCredits`。登记内容还须本人确认。

**交付范围固定**。内部保留无字幕纯净母版。对外清单仅硬字幕 MP4、ASS 与 VTT，复制路径不会授权外发。签发单如带 `delivery`，原样沿用当批清单。

正剧签发单另记集号 `episode`（正整数、`EP05` 或 `第5集`，不夹展示标题）、成片版本 `version` 和实测秒数 `durationSec`。主创确认定稿归档后按[正剧定稿封存](../工作室/入口/使用.md#正剧定稿封存)保存历史清单。新片首次封存复核采用的 REPORT 及同批 `release`。旧制补登只收原 v2 正式批，须有原签发单、技术凭证、独立终审、四件实物及相符的分集和剧本。日常查档走 `质检 封存核验`，重新发布仍按上面的流程执行。

```powershell
node 工作室/入口/工作室.mjs 质检 发布核验 --项目 PJ001 --工程 交付/OpenFilm工程/EP05_工作副本 --签发单 交付/EP05_发布签发单.json
```

`signed_for_release` 后，把 `签发回执.release` 原样登记为关联该集精确版本的 REPORT 并采用。封存自动比对这批证据，缺件或换批即停。无签发单的 `passed` 仅代表技术核验。

## Studio 编辑与正式出片能力

| 编辑 | 正式出片的回读范围 |
| --- | --- |
| 轨道开关 | 编译保留 `locked` 轨原文和关联文件；`timeline.json` 未变更的升级重编译同步保留桌面手调的片段起点、裁点、速度、静音与音量。`hidden` 停画停声，`muted` 停声，片段 `disabled` 跳过该片段。关闭产生的空窗由成片门禁检查。 |
| `<audio>` 与视频同期声 | 读取入出点、速度、静音与音量。片段 `fade` 以秒计。`volume` 曲线的坐标是片源秒数，支持线性与 `ease-in`、`ease-out`、`ease-in-out`。OpenFilm 0.5.5 的独立音频轨需要正播。 |
| 主画 `<video>` | 同步裁点与原声。简单倒放可以回读，与撞击、叠化或对白错位冲突时阻断。跨帧重排需回 `timeline.json` 重算字幕和锚点。手改的视频定位、复杂 CSS 或冲击切片与计划不一致时阻断。 |
| 切镜 `<video>` | 支持位于主画上方、页面层下方的切镜，原声音量随轨道开关。叠层视频透明淡变或混排到页面层上方时阻断。 |
| 叠层 `<iframe>` 和 `<img>` | 走 OpenFilm 透明层渲染。页面的有效时间窗、`overrides`、样式和依赖进入缓存身份。叠层落到主画层下方时阻断。 |

正式母版入口使用 OpenFilm 预检和透明层渲染，再用 FFmpeg 合成双母版。独立技术核验与看片回执都绑定该次实际编码结果。Studio 工程技能的发现与可用是两个步骤，在实际工作副本的 Studio 项目技能里确认内容并授权，移动工程或技能改版后重新确认。
