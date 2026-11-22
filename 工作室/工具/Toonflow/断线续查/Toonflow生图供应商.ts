/** Toonflow 的生图续查入口。宿主将本次画布任务 UUID 随原请求传入。 */
type Context = {
  config: { brokerUrl?: string };
  signal?: AbortSignal;
  saveTaskData?: (receipt: Receipt) => Promise<void>;
  tool: { fetch: typeof fetch };
};

type ImageRequest = {
  taskId?: string;
  model: string;
  prompt: string;
  images?: unknown[];
  mask?: unknown;
  n?: number;
  ratio?: string;
  size?: string;
  quality?: string;
  outputFormat?: string;
  other?: Record<string, unknown>;
};

type Receipt = { taskId: string; brokerUrl: string };
type ImageAsset = { mediaType: "image"; type: "base64"; data: string; mimeType: string };
type Job = { taskId?: string; state?: string; error?: string; result?: { data?: { b64_json?: string }[] } };

const modelId = "gpt-image-2.6-sunburst";
const defaultBrokerUrl = "http://127.0.0.1:51964";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const maxRequestBytes = 20 * 1024 * 1024;
const presets: Record<string, string> = {
  "1:1": "1024x1024", "3:2": "1152x768", "2:3": "768x1152", "4:3": "1152x864", "3:4": "864x1152",
  "16:9": "1280x720", "9:16": "720x1280", "21:9": "1344x576", "9:21": "576x1344", "5:4": "1120x896", "4:5": "896x1120",
};
const nativeRatios: Record<string, string> = { "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536" };

function brokerOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.pathname !== "/"
    || url.username || url.password || url.search || url.hash) {
    throw new Error("生图任务服务需填写本机 HTTP 地址，如 http://127.0.0.1:51964");
  }
  return url.origin;
}

function choice(name: string, value: unknown, options: string[]): string {
  if (typeof value !== "string" || !options.includes(value)) {
    throw new Error(`${name} 仅支持 ${options.join(" / ")}`);
  }
  return value;
}

function resolveSize(size: string | undefined, ratio: string | undefined): string | undefined {
  if (!size) {
    if (ratio && !Object.hasOwn(nativeRatios, ratio)) throw new Error(`比例 ${ratio} 需要选择尺寸档位`);
    return ratio ? nativeRatios[ratio] : undefined;
  }
  if (size === "auto") return size;
  const tier = size.split("（")[0];
  const aspect = ratio || "1:1";
  if (tier === "4K") {
    if (aspect === "16:9") return "3840x2160";
    if (aspect === "9:16") return "2160x3840";
    throw new Error("4K 仅预设 16:9 和 9:16，其他比例请填自定义像素");
  }
  if (tier === "1K" || tier === "2K") {
    const base = Object.hasOwn(presets, aspect) && presets[aspect];
    if (!base) throw new Error("未支持的图片比例");
    return tier === "1K" ? base : base.split("x").map((value) => Number(value) * 2).join("x");
  }
  const pixels = /^(\d+)x(\d+)$/.exec(size);
  if (!pixels?.slice(1).every((value) => Number.isSafeInteger(Number(value)) && Number(value) > 0)) {
    throw new Error("自定义尺寸必须为正整数宽x高");
  }
  return size;
}

function reference(input: unknown): { image_url: string } {
  let value = input;
  if (input && typeof input === "object") {
    const asset = input as { type?: string; data?: unknown; mimeType?: string; url?: unknown; image_url?: unknown };
    if (asset.type === "url") value = asset.url;
    else if (asset.type === "binary" && asset.mimeType && (ArrayBuffer.isView(asset.data)
      || Object.prototype.toString.call(asset.data) === "[object ArrayBuffer]")) {
      const bytes = ArrayBuffer.isView(asset.data)
        ? new Uint8Array(asset.data.buffer, asset.data.byteOffset, asset.data.byteLength) : new Uint8Array(asset.data as ArrayBuffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      value = `data:${asset.mimeType};base64,${btoa(binary)}`;
    } else if (asset.type === "base64" && typeof asset.data === "string" && asset.mimeType) {
      value = asset.data.startsWith("data:") ? asset.data : `data:${asset.mimeType};base64,${asset.data}`;
    } else value = asset.image_url;
  }
  if (typeof value !== "string") throw new Error("无法读取参考图，请检查已连接的图片");
  const raw = value.trim();
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(raw)) return { image_url: raw };
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("远程参考图必须为不含凭据的 HTTPS URL");
  return { image_url: url.toString() };
}

function imagePayload(request: ImageRequest) {
  if (request.model !== modelId) throw new Error("生图续查尚未配置此模型");
  const prompt = request.prompt.trim();
  if (!prompt) throw new Error("请填写生成提示词");
  if ((request.n ?? 1) !== 1) throw new Error("一次任务只生成一张图片");
  const images = request.images ?? [];
  if (images.length > 16) throw new Error("参考图最多 16 张");
  if (request.mask != null && !images.length) throw new Error("蒙版须与参考图同时使用");
  const { customSize, quality, output_format, background, output_compression, moderation, complexity, user, ...rest } = request.other ?? {};
  const unsupported = Object.keys(rest).filter((key) => rest[key] !== "" && rest[key] !== undefined);
  if (unsupported.length) throw new Error(`生图续查尚未支持参数 ${unsupported.join(" / ")}`);
  const payload: Record<string, unknown> = { model: request.model, prompt, n: 1 };
  const size = resolveSize(typeof customSize === "string" && customSize.trim() ? customSize.trim() : request.size, request.ratio);
  if (size) payload.size = size;
  if (request.quality || quality) payload.quality = choice("质量", request.quality || quality, ["auto", "low", "medium", "high", "xhigh", "max"]);
  if (request.outputFormat || output_format) payload.output_format = choice("输出格式", request.outputFormat || output_format, ["png", "jpeg", "webp"]);
  if (background) {
    payload.background = choice("背景", background, ["auto", "opaque", "transparent"]);
    if (background === "transparent" && payload.output_format === "jpeg") throw new Error("透明背景需要 PNG 或 WebP");
  }
  if (output_compression !== undefined && output_compression !== "") {
    if (payload.output_format !== "jpeg" && payload.output_format !== "webp") throw new Error("压缩质量仅适用于 JPEG 或 WebP");
    if (typeof output_compression !== "number" || !Number.isInteger(output_compression)
      || output_compression < 0 || output_compression > 100) throw new Error("压缩质量需为 0–100 的整数");
    payload.output_compression = output_compression;
  }
  if (moderation) payload.moderation = choice("moderation", moderation, ["auto", "low"]);
  if (complexity) payload.complexity = choice("complexity", complexity, ["low", "medium", "high"]);
  if (user !== undefined && user !== "") {
    if (typeof user !== "string" || !user.trim()) throw new Error("user 必须是非空字符串");
    payload.user = user;
  }
  if (images.length) payload.images = images.map(reference);
  if (request.mask != null) payload.mask = reference(request.mask);
  return { operation: images.length ? "edits" : "generations", payload };
}

function waitOneSecond(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1000);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

async function jobRequest(context: Context, receipt: Receipt, signal: AbortSignal, body?: string): Promise<Job> {
  const response = await context.tool.fetch(`${receipt.brokerUrl}/jobs/${receipt.taskId}`, {
    redirect: "error",
    signal,
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body }),
  });
  if (response.status === 404) throw new Error(`任务服务没有原任务 ${receipt.taskId} 的账目，提交结果待核实`);
  if (!response.ok) throw new Error(`生图任务服务 HTTP ${response.status}。可保留任务号 ${receipt.taskId} 继续查询`);
  const job = await response.json() as Job;
  if (job?.taskId !== receipt.taskId) throw new Error("任务服务返回的结果与原任务号不匹配");
  return job;
}

async function readResult(context: Context, receipt: Receipt, signal: AbortSignal, job: Job): Promise<ImageAsset[]> {
  while (job.state === "running") {
    await waitOneSecond(signal);
    job = await jobRequest(context, receipt, signal);
  }
  if (job.state === "failed") {
    throw Object.assign(new Error(job.error || "原生图任务已失败"), { code: "MEDIA_TASK_FAILED" });
  }
  if (job.state === "interrupted") throw new Error(job.error || "原任务结果待核实，请核对中转账目");
  if (job.state !== "succeeded" || !Array.isArray(job.result?.data) || job.result.data.length !== 1) {
    throw new Error("任务服务未返回一张已保存的原图");
  }
  const data = job.result.data[0]?.b64_json;
  if (typeof data !== "string" || !data) throw new Error("任务服务缺少已保存的原图字节");
  const mimeType = data.startsWith("iVBORw0KGgo") ? "image/png"
    : data.startsWith("/9j/") ? "image/jpeg" : data.startsWith("UklGR") ? "image/webp" : "";
  if (!mimeType) throw new Error("任务服务的原图格式无法识别");
  return [{ mediaType: "image", type: "base64", data, mimeType }];
}

function waitSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(300_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export default {
  id: "newApiImageResumable",
  label: "GPT Image 断线续查",
  version: "0.1.0",
  readme: "经本机生图任务服务生成。关闭或重开画布后，按原任务号领取已保全的原图。",
  rules: [
    { type: "input", field: "brokerUrl", title: "本机生图任务服务", value: "http://127.0.0.1:51964" },
  ],
  models: [
    {
      id: "gpt-image-2.6-sunburst",
      label: "GPT Image 2.6-sunburst · 续查",
      type: "image",
      mode: ["text", "singleImage", "multiReference"],
      imageSizes: ["1K", "2K（渠道待验证）", "4K（宽幅，渠道待验证）", "auto"],
      imageRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21", "5:4", "4:5"],
      rules: [
        { type: "input", field: "customSize", title: "自定义像素（优先于档位和比例）", value: "" },
        { type: "select", field: "quality", title: "质量（高档可能增加费用）", value: "",
          options: [{ label: "跟随接口默认", value: "" }, { label: "auto", value: "auto" }, { label: "low", value: "low" },
            { label: "medium", value: "medium" }, { label: "high", value: "high" }, { label: "xhigh", value: "xhigh" }, { label: "max", value: "max" }] },
        { type: "select", field: "output_format", title: "输出格式", value: "",
          options: [{ label: "跟随接口默认", value: "" }, { label: "PNG", value: "png" }, { label: "JPEG", value: "jpeg" }, { label: "WebP", value: "webp" }] },
        { type: "select", field: "background", title: "背景", value: "",
          options: [{ label: "跟随接口默认", value: "" }, { label: "auto", value: "auto" }, { label: "opaque", value: "opaque" },
            { label: "transparent", value: "transparent" }] },
      ],
    },
  ],
  async generateImage(this: Context, request: ImageRequest): Promise<ImageAsset[]> {
    const taskId = request.taskId;
    if (!taskId || !uuid.test(taskId) || !this.saveTaskData) throw new Error("宿主没有提供可保存的画布任务 UUID，无法安全提交");
    this.signal?.throwIfAborted();
    const brokerUrl = brokerOrigin(this.config.brokerUrl || defaultBrokerUrl);
    const body = JSON.stringify(imagePayload(request));
    if (new TextEncoder().encode(body).byteLength > maxRequestBytes) throw new Error("生图请求超过 20 MiB，请减少参考图体积");
    const receipt = { taskId, brokerUrl };
    await this.saveTaskData(receipt);
    const signal = waitSignal(this.signal);
    const job = await jobRequest(this, receipt, signal, body);
    return readResult(this, receipt, signal, job);
  },
  async resumeTask(this: Context, receipt: Receipt): Promise<ImageAsset[]> {
    if (!receipt || typeof receipt.taskId !== "string" || !uuid.test(receipt.taskId) || typeof receipt.brokerUrl !== "string") {
      throw new Error("原生图任务缺少有效的恢复凭据");
    }
    const original = { taskId: receipt.taskId, brokerUrl: brokerOrigin(receipt.brokerUrl) };
    const signal = waitSignal(this.signal);
    const job = await jobRequest(this, original, signal);
    return readResult(this, original, signal, job);
  },
};
