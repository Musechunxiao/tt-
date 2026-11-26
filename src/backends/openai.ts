/**
 * OpenAI 兼容图像后端。
 *
 * 面向「填一个 baseURL + key 就能出图」的中转站/官方端点：拉模型清单 → 选模型 → 文生图。
 *
 * ⚠⚠ 为什么不只写一条 `/images/generations`：这个协议的图像侧在真实世界里分裂成三片，
 * 而且都是从同一个 baseURL 出去的——
 *   1. OpenAI 官方 Images API：POST {base}/images/generations → data[0].b64_json
 *   2. 大量中转站：同一条路径，但只给 data[0].url（临时签名链接，必须当场取）
 *   3. 只实现了 chat 的网关（Gemini / Qwen 系中转）：POST {base}/chat/completions，
 *      图在 choices[0].message.images[]
 * 于是本模块的请求顺序是**先标准、再降级**，并把每一步的失败原因收好，
 * 最后统一报一条人话——否则用户只看到「HTTP 400」，无从下手。
 *
 * ⚠ 参数兼容：`response_format` 与 `size` 是中转站最常拒的两个字段。
 * 两者都按「去掉该字段重试一次」处理，而不是直接失败：这两个字段都不是出图的必要条件。
 */

/** 图像模型名的关键字表。命中任一即视为图像模型（不区分大小写）。 */
export const OPENAI_IMAGE_HINTS: readonly string[] = [
  'image',
  'dall-e',
  'dalle',
  'flux',
  'stable-diffusion',
  'sd3',
  'sdxl',
  'seedream',
  'qwen-image',
  'wanx',
  'cogview',
  'kolors',
  'imagen',
  'gpt-image',
  'midjourney',
  'nano-banana',
];

/** 尺寸档：与站点其它后端一致的三档方向 + 常见方形。 */
export interface OpenAISizePreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

export const OPENAI_SIZE_PRESETS: readonly OpenAISizePreset[] = [
  { id: 'square', label: '方形 1024×1024', width: 1024, height: 1024 },
  { id: 'portrait', label: '竖版 1024×1536', width: 1024, height: 1536 },
  { id: 'landscape', label: '横版 1536×1024', width: 1536, height: 1024 },
  { id: 'wide', label: '宽幅 1536×864', width: 1536, height: 864 },
];

export function openaiSizePreset(id: string): OpenAISizePreset | undefined {
  return OPENAI_SIZE_PRESETS.find(s => s.id === id);
}

export interface OpenAISettings {
  /** 形如 https://api.openai.com/v1；结尾斜杠会被归一。 */
  baseURL: string;
  apiKey: string;
  /** 选中的模型 id。 */
  model: string;
  /** 尺寸档 id；空 = square。 */
  sizeId: string;
  /** 正向质量词前缀（可空）。 */
  qualityTags: string;
  /** 负面提示词（多数网关不支持，按需并入正向）。 */
  negativePrompt: string;
  /** 展示全部模型（含不像图像模型的）。 */
  showAllModels: boolean;
}

export function openaiDefaults(): OpenAISettings {
  return {
    baseURL: '',
    apiKey: '',
    model: '',
    sizeId: 'square',
    qualityTags: '',
    negativePrompt: '',
    showAllModels: false,
  };
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeOpenAI(raw: unknown, d: OpenAISettings): OpenAISettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    baseURL: text(r.baseURL, d.baseURL),
    apiKey: text(r.apiKey, d.apiKey),
    model: text(r.model, d.model),
    sizeId: text(r.sizeId, d.sizeId),
    qualityTags: text(r.qualityTags, d.qualityTags),
    negativePrompt: text(r.negativePrompt, d.negativePrompt),
    showAllModels: bool(r.showAllModels, d.showAllModels),
  };
}

/** 归一 baseURL：去尾部斜杠，缺协议时补 https。 */
export function openaiBase(conn: Pick<OpenAISettings, 'baseURL'>): string {
  const raw = conn.baseURL.trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) return `https://${raw}`;
  return raw;
}

/**
 * 明文 http 在 Android WebView（usesCleartextTraffic=false）下必然失败。
 * 这不是「可能有问题」，是确定发不出去——所以前置拦掉，而不是让用户等 30 秒超时。
 */
export function openaiPlainHttpProblem(conn: Pick<OpenAISettings, 'baseURL'>): string {
  const base = openaiBase(conn);
  if (!base) return '';
  if (!/^http:\/\//i.test(base)) return '';
  // 本机回环在部分宿主上放行，其余一律拦
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(base)) return '';
  return '明文 http 地址在 App 内会被安全策略拦下：请改用 https，或将该服务放到宿主代理后面';
}

/** 是否是图像模型名。 */
export function looksLikeImageModel(id: string): boolean {
  const s = id.toLowerCase();
  return OPENAI_IMAGE_HINTS.some(h => s.includes(h));
}

/**
 * 模型条目：带上服务端自报的类型。
 *
 * ⚠⚠ 为什么不能只靠名字筛：端脑云（Cephalon）的 /models 把图像模型标成
 * `model_type: "picture"`，而 `NanoBanana2` 这种 id 里**一个图像关键字都没有**——
 * 纯名字过滤会把它整条丢掉。有结构化字段就必须优先用结构化字段。
 */
export interface OpenAIModelEntry {
  id: string;
  /** 服务端自报的类型；常见取值 language / picture / image / video / reader / search。 */
  type: string;
  /** 少数网关用 mode 表达用途（chat / image / embedding）。 */
  mode: string;
}

/** 服务端把图像模型标成这些类型时直接认。 */
const IMAGE_TYPES = new Set(['picture', 'image', 'images']);

/** 抽模型条目；服务端没给类型时留空串，交给名字关键字兜底。 */
export function extractModelEntries(data: unknown): OpenAIModelEntry[] {
  const out: OpenAIModelEntry[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) {
      out.push({ id: v.trim(), type: '', mode: '' });
      return;
    }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const id = o.id ?? o.name;
    if (typeof id !== 'string' || !id.trim()) return;
    const type = typeof o.model_type === 'string' ? o.model_type : typeof o.type === 'string' ? o.type : '';
    const mode = typeof o.mode === 'string' ? o.mode : '';
    out.push({ id: id.trim(), type: type.toLowerCase(), mode: mode.toLowerCase() });
  };
  if (Array.isArray(data)) data.forEach(push);
  else if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.data)) o.data.forEach(push);
    else if (Array.isArray(o.models)) o.models.forEach(push);
  }
  // 去重：同 id 只留第一条
  const seen = new Set<string>();
  return out.filter(e => (seen.has(e.id) ? false : (seen.add(e.id), true)));
}

/** 从 /models 的返回体里抽 id 列表（兼容 data[] / 裸数组 / models[]）。 */
export function extractModelIds(data: unknown): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) out.push(v.trim());
    else if (v && typeof v === 'object') {
      const id = (v as { id?: unknown }).id ?? (v as { name?: unknown }).name;
      if (typeof id === 'string' && id.trim()) out.push(id.trim());
    }
  };
  if (Array.isArray(data)) data.forEach(push);
  else if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.data)) o.data.forEach(push);
    else if (Array.isArray(o.models)) o.models.forEach(push);
  }
  return [...new Set(out)];
}

/**
 * 过滤出可用的图像模型；showAll 时不过滤。
 *
 * 判定顺序：**服务端自报的 model_type / mode 优先**，没有再退回名字关键字。
 * 这样 `NanoBanana2`（type=picture、名字无关键字）不会被误杀，
 * 而 `qwen-image-2.1-turbo` 两条判据都命中。
 */
export function filterImageModels(entries: (string | OpenAIModelEntry)[], showAll: boolean): string[] {
  const list = showAll
    ? entries
    : entries.filter(e => {
        if (typeof e === 'string') return looksLikeImageModel(e);
        if (IMAGE_TYPES.has(e.type)) return true;
        if (e.mode === 'image') return true;
        // 服务端给了明确的非图像类型（language / video / reader / search）就别再按名字猜
        if (e.type) return false;
        return looksLikeImageModel(e.id);
      });
  const ids = list.map(e => (typeof e === 'string' ? e : e.id));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

function authHeader(conn: Pick<OpenAISettings, 'apiKey'>): Record<string, string> {
  const key = conn.apiKey.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/**
 * 把供应商的 error 归一成人话。
 * ⚠ 只取 error.message / message，不透传整段 JSON——中转站的报错正文里常带 key 片段。
 */
async function readError(response: Response, label: string): Promise<Error> {
  let detail = '';
  try {
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const err = parsed.error;
      if (err && typeof err === 'object') {
        const m = (err as { message?: unknown }).message;
        detail = typeof m === 'string' ? m : String(err);
      } else if (typeof err === 'string') {
        detail = err;
      } else if (typeof parsed.message === 'string') {
        detail = parsed.message;
      } else {
        detail = raw.slice(0, 200);
      }
    } catch {
      detail = raw.slice(0, 200);
    }
  } catch {
    /* 读不出正文就算了 */
  }
  // 避免把 key 前缀泄进报错
  detail = detail.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***').replace(/\s+/g, ' ').slice(0, 300);
  const hint =
    response.status === 401
      ? 'API Key 无效或未授权'
      : response.status === 403
        ? '该 Key 无权调用此模型'
        : response.status === 404
          ? '接口路径不存在：确认 baseURL 是否要带 /v1'
          : response.status === 429
            ? '限流或额度用尽'
            : response.status >= 500
              ? '供应商服务端错误'
              : '';
  return new Error(`${label}失败（HTTP ${response.status}）${hint ? ` · ${hint}` : ''}${detail ? ` · ${detail}` : ''}`);
}

/** 拉模型清单。失败时抛人话错误；明文 http 在发请求前就拦下。 */
export async function fetchOpenAIModels(
  conn: Pick<OpenAISettings, 'baseURL' | 'apiKey' | 'showAllModels'>,
  signal?: AbortSignal,
): Promise<string[]> {
  const problem = openaiPlainHttpProblem(conn);
  if (problem) throw new Error(problem);
  const base = openaiBase(conn);
  if (!base) throw new Error('还没填 baseURL');
  if (!conn.apiKey.trim()) throw new Error('还没填 API Key');

  // ⚠ URL 写错时的表现是「Failed to fetch」而不是 404：请求打到 nginx 的 404 或 403 页，
  // 那一页通常**不带 CORS 头**，浏览器于是把它报成网络错误。用户会以为是自己密钥错了。
  // 所以这里按候选路径逐个试，并把网络错误翻译成能照着改的话。
  const candidates = modelUrlCandidates(base);
  const failures: string[] = [];
  let lastNetworkError = '';

  for (const url of candidates) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json', ...authHeader(conn) },
        signal,
      });
    } catch (error) {
      // TypeError 基本就是 CORS / DNS / 明文被拦
      lastNetworkError = (error as Error).message || 'network error';
      failures.push(`${url} → ${lastNetworkError}`);
      continue;
    }
    if (response.status === 404 || response.status === 405) {
      failures.push(`${url} → HTTP ${response.status}（路径不存在）`);
      continue;
    }
    if (!response.ok) {
      const err = await readError(response, '读取模型列表');
      (err as Error & { status?: number }).status = response.status;
      // 鉴权错误与限流与路径无关，换路径也没用，直接抛
      if (response.status === 401 || response.status === 403 || response.status === 429) throw err;
      failures.push(`${url} → ${err.message}`);
      continue;
    }
    const raw = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      failures.push(`${url} → 返回的不是合法 JSON`);
      continue;
    }
    const entries = extractModelEntries(data);
    if (!entries.length) {
      failures.push(`${url} → 没有返回任何模型`);
      continue;
    }
    const models = filterImageModels(entries, conn.showAllModels);
    if (!models.length) {
      // 不当作彻底失败：把全部模型交出去，面板上有「显示全部模型」兜底
      throw new Error(
        `服务端返回 ${entries.length} 个模型，但没有识别出图像模型。` +
          `打开「显示全部模型」可手动选；也可以在下方直接手填模型名。`,
      );
    }
    return models;
  }

  if (lastNetworkError && failures.length === candidates.length) {
    // ⚠ 三种成因都会表现成同一个 `Failed to fetch`，全部列出来，让用户能逐条排除：
    //   1. 服务端按 Origin 白名单拦跨域（端脑云就是这样：只允许它自己的 Origin，
    //      其它来源回 403 且**不带 CORS 头**，浏览器于是报网络错误）
    //   2. 地址少写/多写版本段
    //   3. 明文 http 被 App 拦
    throw new Error(
      `无法连接（${lastNetworkError}）。这通常不是 Key 的问题，按顺序排查：` +
        `① 该站可能拒绝跨域调用——端脑云的网关只放行它自己的 Origin，` +
        `从浏览器/App 直连一律被拦成 Failed to fetch，必须用一个不带 Origin 的中继转发（交付包 relay/ 目录有现成的）；` +
        `② 地址要填到版本段：https://cephalon.cloud/user-center/v1（不是 /user-center）；` +
        `③ 明文 http:// 会被 App 拦掉。试过的地址：${failures.join('；')}`,
    );
  }
  throw new Error(`读取模型列表失败：${failures.join('；')}`);
}

/**
 * 候选模型清单地址。
 *
 * 用户填 baseURL 时最常见的两种偏差：多写/少写版本段。两次尝试即可覆盖，
 * 又不会因为乱试把请求打到不相干的服务上。
 */
export function modelUrlCandidates(base: string): string[] {
  const b = base.replace(/\/+$/, '');
  const out = [`${b}/models`];
  // 已经以 /v1 结尾就不再补；否则补一次 /v1
  if (!/\/v\d+$/i.test(b)) out.push(`${b}/v1/models`);
  return out;
}

export interface OpenAIGenInput {
  prompt: string;
  nl?: string;
  negative?: string;
  seed?: number;
  size: 'portrait' | 'landscape' | 'square';
}

export interface OpenAIGenOutput {
  /** data URL，直接可显示。 */
  dataUrl: string;
  format: string;
  width: number;
  height: number;
  /** 实际生效的尺寸字符串（供应商可能不认我们给的，回传实际值便于留痕）。 */
  sizeText: string;
  /** 走的是哪条路径：images | images-url | chat。 */
  route: string;
  /** 回退记录（哪些字段被去掉重试过），用于面板提示。 */
  retries: string[];
}

/** 按方向取尺寸预设。 */
export function openaiSizeFor(
  conn: Pick<OpenAISettings, 'sizeId'>,
  orientation: 'portrait' | 'landscape' | 'square',
): OpenAISizePreset {
  const chosen = openaiSizePreset(conn.sizeId);
  if (chosen) return chosen;
  // 没选档就按方向给默认
  return orientation === 'portrait'
    ? { id: 'portrait', label: '竖版 1024×1536', width: 1024, height: 1536 }
    : orientation === 'landscape'
      ? { id: 'landscape', label: '横版 1536×1024', width: 1536, height: 1024 }
      : { id: 'square', label: '方形 1024×1024', width: 1024, height: 1024 };
}

/** 拼最终正向提示词：质量词 + 正文 + 自然语言 +（可选的）负面并入。 */
export function composeOpenAIPrompt(
  conn: Pick<OpenAISettings, 'qualityTags' | 'negativePrompt'>,
  input: OpenAIGenInput,
): string {
  const parts = [
    conn.qualityTags.trim(),
    input.prompt.trim(),
    (input.nl ?? '').trim(),
  ].filter(Boolean);
  // 多数网关没有 negative 字段；不写进去等于负面词被静默吞掉。
  // 这里退化为「排除 X」的自然语言，至少让模型看见。
  const neg = [conn.negativePrompt.trim(), (input.negative ?? '').trim()].filter(Boolean).join(', ');
  const body = parts.join(', ');
  return neg ? `${body}\navoid: ${neg}` : body;
}

interface ImageCandidate {
  b64?: string;
  url?: string;
}

/** 从任意形状的返回体里挖图：覆盖 b64_json / url / chat.images[]。 */
export function extractImageCandidates(data: unknown): ImageCandidate[] {
  const out: ImageCandidate[] = [];
  const pushItem = (item: unknown) => {
    if (typeof item === 'string') {
      // 有的网关直接把 base64 或 URL 放在数组里
      if (/^https?:\/\//i.test(item)) out.push({ url: item });
      else if (/^data:image\//i.test(item)) out.push({ b64: item.replace(/^data:[^;]+;base64,/i, '') });
      else if (item.length > 256) out.push({ b64: item });
      return;
    }
    if (!item || typeof item !== 'object') return;
    const o = item as Record<string, unknown>;
    const b64 = o.b64_json ?? o.b64 ?? o.base64;
    const url = o.url;
    // chat 的 images[] 条目形如 { type:'image_url', image_url:{ url } } 或 { url }
    const imageUrl = o.image_url;
    if (typeof b64 === 'string' && b64) out.push({ b64 });
    else if (typeof url === 'string' && url) out.push({ url });
    else if (imageUrl && typeof imageUrl === 'object') {
      const u = (imageUrl as { url?: unknown }).url;
      if (typeof u === 'string' && u) out.push({ url: u });
    } else if (typeof imageUrl === 'string' && imageUrl) out.push({ url: imageUrl });
  };

  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.data)) o.data.forEach(pushItem);
    if (Array.isArray(o.images)) o.images.forEach(pushItem);
    if (Array.isArray(o.output)) o.output.forEach(pushItem);
    if (Array.isArray(o.choices)) {
      for (const c of o.choices) {
        const msg = (c as { message?: unknown }).message;
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as Record<string, unknown>;
        if (Array.isArray(m.images)) m.images.forEach(pushItem);
        if (typeof m.content === 'string') pushItem(m.content);
        if (Array.isArray(m.content)) m.content.forEach(pushItem);
      }
    }
  }
  return out;
}

/** 把 URL 拉成 data URL。签名链接是临时的，必须当场取。 */
async function fetchAsDataUrl(url: string, signal?: AbortSignal): Promise<{ dataUrl: string; format: string }> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`下载生成结果失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  const format = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const buf = await blob.arrayBuffer();
  // 分块转 base64，避免大图把 String.fromCharCode 的参数表撑爆
  const bytes = new Uint8Array(buf);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const mime = blob.type || 'image/png';
  return { dataUrl: `data:${mime};base64,${btoa(binary)}`, format };
}

/**
 * 出图。三条路径按顺序尝试，每条都保留失败原因。
 *
 * ⚠ 重试原则：**只在「字段不被支持」时去掉字段重发**（400/422/415），
 * 401/403/429 一律直接报错——那些重发多少次都一样，只会拖长用户等待。
 */
export async function generateOpenAIImage(
  conn: OpenAISettings,
  input: OpenAIGenInput,
  signal?: AbortSignal,
): Promise<OpenAIGenOutput> {
  const problem = openaiPlainHttpProblem(conn);
  if (problem) throw new Error(problem);
  const base = openaiBase(conn);
  if (!base) throw new Error('还没填 baseURL');
  if (!conn.apiKey.trim()) throw new Error('还没填 API Key');
  if (!conn.model.trim()) throw new Error('还没选模型');

  const size = openaiSizeFor(conn, input.size);
  const prompt = composeOpenAIPrompt(conn, input);
  const retries: string[] = [];
  const failures: string[] = [];

  /** 一次 POST；返回候选图列表。 */
  const post = async (path: string, body: Record<string, unknown>): Promise<ImageCandidate[]> => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeader(conn) },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const err = await readError(response, path === '/chat/completions' ? '对话生图' : '出图');
      (err as Error & { status?: number }).status = response.status;
      throw err;
    }
    const raw = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('出图接口返回的不是合法 JSON');
    }
    const candidates = extractImageCandidates(data);
    if (!candidates.length) {
      const keys = data && typeof data === 'object' ? Object.keys(data as object).join(', ') : typeof data;
      throw new Error(`响应里没有图片数据（顶层字段：${keys}）`);
    }
    return candidates;
  };

  const statusOf = (e: unknown): number | undefined => (e as { status?: number }).status;
  /** 这些状态说明「字段不被接受」，值得去掉字段再试。 */
  const worthRetryWithoutField = (e: unknown): boolean => {
    const s = statusOf(e);
    return s === 400 || s === 415 || s === 422;
  };

  // ---- 路径 1/2：images/generations ----
  const sizeTextX = `${size.width}x${size.height}`;
  const baseBody: Record<string, unknown> = {
    model: conn.model.trim(),
    prompt,
    n: 1,
  };
  let body: Record<string, unknown> = { ...baseBody, size: sizeTextX, response_format: 'b64_json' };

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const candidates = await post('/images/generations', body);
      const first = candidates[0];
      if (first.b64) {
        return {
          dataUrl: `data:image/png;base64,${first.b64}`,
          format: 'png',
          width: size.width,
          height: size.height,
          sizeText: typeof body.size === 'string' ? body.size : 'default',
          route: 'images',
          retries,
        };
      }
      if (first.url) {
        const { dataUrl, format } = await fetchAsDataUrl(first.url, signal);
        return {
          dataUrl,
          format,
          width: size.width,
          height: size.height,
          sizeText: typeof body.size === 'string' ? body.size : 'default',
          route: 'images-url',
          retries,
        };
      }
      // 候选里既无 b64 也无 url —— 交给下面的 chat 回退
      failures.push('images/generations 返回了图片条目但取不到数据');
      break;
    } catch (error) {
      const status = statusOf(error);
      // 404：这条路径整个不存在，直接降级到 chat
      if (status === 404) {
        failures.push(String((error as Error).message));
        break;
      }
      if (!worthRetryWithoutField(error)) throw error;
      // 先撤 response_format，再撤 size，然后放弃这条路径
      if ('response_format' in body) {
        delete body.response_format;
        retries.push('已去掉 response_format 重试');
        continue;
      }
      if ('size' in body) {
        delete body.size;
        retries.push('已去掉 size 重试');
        continue;
      }
      failures.push(String((error as Error).message));
      break;
    }
  }

  // ---- 路径 3：chat/completions（只实现了对话的网关）----
  try {
    const candidates = await post('/chat/completions', {
      model: conn.model.trim(),
      messages: [{ role: 'user', content: prompt }],
      modalities: ['image', 'text'],
    });
    const first = candidates[0];
    if (first.b64) {
      return {
        dataUrl: `data:image/png;base64,${first.b64}`,
        format: 'png',
        width: size.width,
        height: size.height,
        sizeText: 'default',
        route: 'chat',
        retries,
      };
    }
    if (first.url) {
      const { dataUrl, format } = await fetchAsDataUrl(first.url, signal);
      return {
        dataUrl,
        format,
        width: size.width,
        height: size.height,
        sizeText: 'default',
        route: 'chat',
        retries,
      };
    }
    failures.push('chat/completions 返回里没有图片');
  } catch (error) {
    failures.push(String((error as Error).message));
  }

  throw new Error(`生图失败：${failures.join('；')}`);
}
