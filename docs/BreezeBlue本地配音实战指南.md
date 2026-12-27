# BreezeBlue（Breeze-TTS-2 v0.1.7）本地配音实战指南

> **适用范围**：本工作室本机部署的 `HoppouAI/Breeze-TTS-2.cpp v0.1.7`（Windows x64 Vulkan，`models/breeze-tts-2-q8_0.gguf`，仅限本机研究/非商业用途）。  
> **核心价值**：**0 积分**本地出音，RX 7900 XTX 上单句约 `3.2x–3.4x` 实时、首包 `~80 ms`。用对了像真演员，用错了就会退化成机械随机音。

---

## 一、P0 致命铁律：`Form` 与 `JSON` 两条接口的字段完全不同！

`POST http://127.0.0.1:8087/v1/audio/speech` 会按 `Content-Type` 自动分流，**两条路径的字段名不通用**：

| 语义 | **原生 Form 路径（推荐主力）**<br>`multipart/form-data` / `urlencoded` | **OpenAI 兼容 JSON 路径**<br>`application/json` | 踩坑说明 |
| :--- | :--- | :--- | :--- |
| **待读台词（必填）** | `text` | `input` | 只放纯净台词，严禁混入语气/音色描述 |
| **音色/情绪指令** | `instruction` | `instructions` | 英文单数 vs 复数，别拼混 |
| **已存 `.breeze` ID** | **`voice_id`** | **`voice`**（字符串或 `{"id":"..."}`） | **【P0 事故根因】JSON 路径不认 `voice_id`！错传会被静默忽略，100% 退化为无锚点随机 `gen design`！** |
| **零样本参考音频** | `ref_audio`（WAV 文件） | *不支持* | 同字节＋同 `ref_text` 自动命中服务端内存哈希缓存 |
| **参考音频逐字稿** | `ref_text`（带 `ref_audio` **必填**） | *不支持* | 须含标点精确一致，否则克隆严重劣化 |
| **返回音频格式** | 固定 **headerless `s16le` 24kHz mono PCM** | `response_format`: `wav`（流式占位头）/ `mp3` / `pcm` | Form 直管喂 FFmpeg 最稳；JSON 的 WAV 必须修长度头 |
| **语速参数** | *无原生参数* | `speed`（**被静默忽略**） | 语速只能靠 `instruction` 与标点控制 |

### 唯一验真手段：查服务端日志
每次带 `ref_audio` 或已固化 `.breeze` 跑完，立刻看 `工作室/缓存/运行日志/Breeze_v0.1.7_研究试用_20261111/服务.stdout.log` 尾部：
- 命中参考音色应打印 **`gen  direction`**（带自定义指令）或 **`gen  clone`**（中性复刻）；
- 如果打印 **`gen  design`**，说明你的参考字段名写错或未生效，**立刻停下重查，别白听！**

> **`curl` 避坑**：文本以 `(` 开头（如 `(sigh)`）时，必须用 `--form-string "text=(sigh) ..."` 而**不要用 `-F`**，否则 curl 会把它当 multipart group 解析，模型会把 boundary 读出来。

---

## 二、四模式选型决策树与参数推荐表

常驻角色定声底用平稳、无混响的一代单人干声，禁止把嘶喊或哭腔当常驻母版。平叙优先用一代母版，其次选同集干净对白，预演导轨排最后。高情绪补音按下表选同集切片。固定声线的音域、口音和常态语速沿用声线总表，只替换当镜情绪和气口。

| 场景 | 选型模式与通道 | `cfg_scale` | `temperature` | 关键要点与禁区 |
| :--- | :--- | :---: | :---: | :--- |
| **强情绪单人弹幕 / 群众吐槽** | **无锚点 Voice Design**（不填 `voice`/`voice_id`/`ref_audio`） | `1.40–1.55` | `0.72–0.78` | 用具体生理状态词写 `instruction`，加「直接开口不要停顿叹气、单人纯净干声无叠声」；每句抽 `4–6` 个 seed 实听择优 |
| **常驻角色带鲜活情绪补音** | **Form `ref_audio` + 精确 `ref_text`（Voice Direction）** | `1.60–1.70` | `0.72–0.78` | 优先取**同集 3–6s 鲜活原声切片**或一代纯净干声母版；双段式 `instruction`＝`[冻结基底音色词] + [本镜当下情绪]`，防 `cfg=1.0` 出平淡播音腔 |
| **纯净单人固定音色复刻**（宇宙意志/系统） | **Form `ref_audio` + 中性指令** | `1.0–1.35` | `0.70–0.75` | 一代冻结母版直出，**严禁二次克隆**防音色漂移 |
| **平缓常驻 / 素人吐槽** | **已固化 `.breeze`**（Form 填 `voice_id`；JSON 填 `voice`） | `1.15–1.40` | `0.70–0.78` | 严禁拿平缓 `netizen_*.breeze` 硬拉 `cfg ≥ 1.8` 嘶喊；严禁把多人齐喊母版固化成 `.breeze` |
| **触发非常用声学事件标签** | `(laugh)` / `(sigh)` / `[笑]` / `[叹气]` | `2.0–3.0` | 默认 | 仅单句应急（`>2.0` 易发尖粗糙）；**紧凑弹幕严禁乱塞 `(gasp)/(chuckle)`**（会塞入 `0.6–1.2s` 喘气直接爆窗） |
| **极短高能句（`≤ 6` 字）** | 「前导词＋目标句」 | 同上 | 同上 | 让目标句自然落尾后再裁净前导词，**严禁把一句完整话拆成 3–4 字碎片单念**，严禁句尾加多余词中途硬切 |

### 写活人演技 `instruction` 的 5 维公式
不要写“惊讶语气”“伤心语气”等空洞形容词，改写成演员能照着演的**生理状态**：
1. **情境与对象**：正在看什么 / 对谁说话（例：`看户外生存直播看到热血沸腾`）
2. **意图**：想干什么（例：`忍不住拍腿叫好 / 眼红破防又心疼地骂一句`）
3. **情绪与边界**：明确强度，防止演过头（例：`欣慰又微微激动，平稳真挚绝对不要哭腔或刻意做作`）
4. **节奏与气口**：明确快慢与无前奏（例：`语速偏快干脆利落，直接开口不要停顿叹气`）
5. **洁净底噪**：锁定单人干声（例：`单人纯净干声无叠声无合唱，不含音乐或环境声`）

### 其他重要参数避坑
- **`split_chars`**：单句或短段可设为 `0`（整句一气呵成）；但超过 `60–90s` 的长文**严禁设 `0`**，否则会在帧上限前丢词乱念。
- **`max_new_tokens`**：单位是帧（`80 ms/帧`），仅是防跑飞安全阀，**不是时长控制器**；设太小会直接截断尾音。
- **`top_p < 1.0` 或 `top_k > 256`**：会导致 depth decoder 退化为逐层提交，推理变慢，日常保持默认（`top_p=1.0`, `top_k=50`）。
- **确定性**：同 `seed` 在 `--parallel 1` 下逐字节可复现；CLI 与 API 输出之间 PCM 不逐字节一致。

---

## 三、服务启停、GPU 锁与声场后处理闭环

### 3.1 同会话启停（防占死 `.gpu-render.lock`）
```powershell
# 1. 启动（占用 .gpu-render.lock，阻止与 Topaz/OpenFilm/Blender 并发撞卡 OOM）
node 工作室/本地模型/Breeze-TTS-2_研究试用/控制研究服务.mjs start
# 2. 跑你的合成脚本（合成完立刻查 服务.stdout.log 验明 gen direction / gen design）
# 3. 立即停服释放约 3.8 GiB 显存与锁
node 工作室/本地模型/Breeze-TTS-2_研究试用/控制研究服务.mjs stop
```

### 3.2 封装规范 WAV 与弹幕滤波（严禁老式电话带通）
- **Form 裸 PCM 转工程标准 WAV（48kHz / 24-bit mono）**：
  ```bash
  ffmpeg -y -f s16le -ar 24000 -ac 1 -i pipe:0 -ar 48000 -c:a pcm_s24le out.wav
  ```
- **JSON `response_format: "wav"` 修长度头**：覆写偏移 `4`（`buf.length - 8`）与 `'data'` chunk size（`buf.length - (off + 8)`，注意奇数字节对齐跳过）。
- **现代直播有声弹幕 EQ + `-16 LUFS` + 左右 `±14%` 声像**（单声道源**严禁引用不存在的 `c1`**）：
  - 左偏（`-14%`）：
    `highpass=f=95,lowshelf=g=-1.5:f=180,acompressor=threshold=-19dB:ratio=2.2:attack=8:release=100:makeup=1.1,equalizer=f=6800:t=q:w=1.2:g=-2.0,lowpass=f=10500,loudnorm=I=-16:TP=-1.5:LRA=7,pan=stereo|c0=1.00*c0|c1=0.86*c0`
  - 右偏（`+14%`）：把末尾改为 `pan=stereo|c0=0.86*c0|c1=1.00*c0`。
- **混音与排期硬尺子**：
  - 弹幕响度压在主角干声下 **`-2.5 ~ -3.5 dB`**；单轨 **`0 ms` 零重叠**（相邻弹幕间隔 `≥ 120 ms`，与主角/系统人声间隔 `≥ 200 ms`）；切镜前留足气口，进私域 UI 强制静音。
  - **主观串烧实听**：严禁只看时长/波形放行；必须把挑中的语音夹在本集前后原片台词间实听，发假或串音就换 seed 或降级为 2D 飘字。

---

## 四、可复制的 Node.js `multipart/form-data` 模板

```javascript
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const URL = 'http://127.0.0.1:8087/v1/audio/speech';

/**
 * 调用 BreezeBlue 原生 multipart/form-data 接口，直接封装为 48kHz/24-bit WAV。
 * - 不传 refAudioPath / voiceId  -> Voice Design（强情绪弹幕/原创试音）
 * - 传 refAudioPath + refText    -> Voice Direction（同源鲜活克隆，最推荐）
 * - 传 voiceId                   -> 已固化 .breeze 音色
 */
export async function synthBreezeWav({
  text,
  instruction,
  outWav,
  voiceId = null,
  refAudioPath = null,
  refText = null,
  cfgScale = 1.45,
  temperature = 0.75,
  seed = 42,
  maxNewTokens = 260,
  splitChars = 0,
}) {
  const form = new FormData();
  form.set('text', text);
  form.set('instruction', instruction);
  form.set('cfg_scale', String(cfgScale));
  form.set('temperature', String(temperature));
  form.set('seed', String(seed));
  form.set('max_new_tokens', String(maxNewTokens));
  form.set('split_chars', String(splitChars));

  if (voiceId) {
    form.set('voice_id', voiceId);
  } else if (refAudioPath) {
    if (!refText) throw new Error('使用 ref_audio 时必须提供精确一致的 ref_text！');
    const wavBytes = fs.readFileSync(refAudioPath);
    form.set('ref_audio', new Blob([wavBytes], { type: 'audio/wav' }), 'ref.wav');
    form.set('ref_text', refText);
  }

  const res = await fetch(URL, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(75000),
  });
  if (!res.ok) throw new Error(`BreezeBlue HTTP ${res.status}: ${await res.text()}`);
  const pcm = Buffer.from(await res.arrayBuffer());
  if (pcm.length < 4800) throw new Error(`BreezeBlue 返回 PCM 过短: ${pcm.length} bytes`);

  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0',
    '-ar', '48000', '-c:a', 'pcm_s24le',
    outWav,
  ], { input: pcm });
}
```
