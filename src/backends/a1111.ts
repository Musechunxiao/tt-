/**
 * A1111 / Nightmare 出图后端。
 *
 * A1111-compatible 两种传输:
 * - server(默认):POST 同源 `/api/sd/*`,由宿主(TauriTavern 等)的 Rust/服务端代发。
 *   Android WebView 的明文网络策略与 CORS 不作用于页面请求；手机同机优先使用此路径。
 * - direct:页面直接 fetch `http://host:port/sdapi/v1/*`。需要服务端允许浏览器页面(跨域)
 *   且宿主允许明文 http;桌面 SillyTavern + 同机 A1111 时最直接。
 *
 * A1111 两种传输模式都走 `/sdapi/v1/txt2img`,图片回 images[0] 的完整 PNG base64。
 * Metheus 通过单独的 API flavor 使用精简字段集；server 走同语义的 `/sdapi/v1/txt2img`,
 * direct 走原生 `/generate` SSE，不冒充完整 A1111。
 */

import { parseSize, pickSize, type ImageSize, type Orientation } from '@/backends/size';
import type { ComfyImageResult } from '@/backends/comfyui';
import type { GenerationParams } from '@/generationMeta';
import { getContext } from '@/st/context';

export type A1111Mode = 'server' | 'direct';

/** A1111-compatible API dialect. Metheus implements a narrower local txt2img contract. */
export type A1111ApiFlavor = 'a1111' | 'metheus';

export function normalizeA1111ApiFlavor(value: unknown): A1111ApiFlavor {
  return value === 'metheus' ? 'metheus' : 'a1111';
}

/** 传输模式;历史配置可能是空串,一律按 server 处理。 */
export function normalizeA1111Mode(value: unknown): A1111Mode {
  return value === 'direct' ? 'direct' : 'server';
}

export interface A1111Settings {
  /** API dialect: full A1111 or Metheus's documented subset. */
  apiFlavor: A1111ApiFlavor;
  /** 服务地址,如 A1111 的 http://127.0.0.1:7860 或 Metheus 的 http://127.0.0.1:8081 */
  url: string;
  /** Basic 凭据原文 `用户名:令牌`;Nightmare 认冒号后的令牌。空串=不鉴权。 */
  auth: string;
  mode: A1111Mode;
  /** 底模 checkpoint 覆盖;空串=用服务端当前模型。 */
  model: string;
  /** 采样器名(`DPM++ 2M SDE`);空串=用服务端/模型默认。 */
  sampler: string;
  /** 调度器(`Karras`/`Automatic`);空串=不指定。 */
  scheduler: string;
  steps: number;
  /** CFG Scale;允许 0(Turbo/LCM 一类模型有意义)。 */
  cfg: number;
  /** 正向前缀(质量词),拼在提示词最前。 */
  qualityTags: string;
  /** 负面提示词。 */
  negativePrompt: string;
  /** Metheus has no negative-conditioning channel; opt in to appending `avoid:` text. */
  metheusAppendNegative: boolean;
  /**
   * LoRA 清单,每行 `文件名@权重`(如 `dmd2_sdxl_4step_lora.safetensors@1.0`)。
   *
   * ⚠⚠ 为什么走**提示词内嵌标签**而不是请求体字段:A1111 协议里 LoRA 本来就没有
   * 标准字段(`alwayson_scripts` 各家实现不一),而 Nightmare 两条路径都认
   * `<lora:name:w>`——它会把标签从正文里剥掉再编码,并把命中的文件合并进节点的
   * `loras` 参数(Fused.kt `withPromptLoras` / `PromptLoras.kt`)。
   * 于是同一个字符串既能走 `/api/sd/generate` 代理,也能走 `/sdapi/v1/txt2img` 直连,
   * 不必依赖任何一家的私有扩展。
   *
   * ⚠ 只在**当前模型家族支持 LoRA**时才生效(Nightmare 里是 SD15_SWAP / SDXL_SWAP /
   * 各 DiT 家族);纯 Anima QNN 包与普通 SDXL 不吃 LoRA,写了会被跳过。
   */
  loraSpec: string;
  /** Metheus LoRA directory names (`name@weight`), separate from A1111 filenames. */
  metheusLoraSpec: string;
  /**
   * 上次读到的 LoRA 文件名清单(缓存,只在客户端用)。
   *
   * ⚠⚠ 为什么要缓存一份:Nightmare 的 HTTP 接口**不列 LoRA**
   * (`/sdapi/v1/*` 只答 txt2img/sd-models/options/samplers/progress;
   * `/models` 只回 checkpoint;`list_loras` 只存在于它给自家 agent 的工具集)。
   * 文件本身在 `Download/Nightmare/models/_loras/`,所以清单是**用户在插件里点一次
   * 「读取」时由宿主把目录读给他看**,不是从服务端拉。缓存下来是为了下次开面板
   * 直接有下拉可选,不必每次重读。
   */
  loraNames: string[];
  /**
   * 用户自己补进来的 LoRA 名(与 `loraNames` 合并成下拉候选)。
   *
   * ⚠ 为什么需要这一项:TT 的插件沙箱**没有**读取文件系统的命令
   * (`file_commands` 只有上传/删除/校验用户文件,`image_commands` 只有用户图库,
   *  `sd_handle` 的 action 表里没有列目录)。所以插件端读不到
   * `Download/Nightmare/models/_loras/`,下拉只能由「已知清单 + 用户补充」构成。
   * 一旦宿主补上列目录的能力,这里换成自动读取即可,接口形状不用动。
   */
  loraExtraNames: string[];
  /** 竖屏尺寸,如 832×1216。 */
  portraitSize: string;
  /** 横屏尺寸,如 1216×832。 */
  landscapeSize: string;
}

/**
 * 本机安装时的已知 LoRA 名称快照，仅作为候选项；它不是服务端实时清单。
 * 保留此列表与提示词模型族/基础词预设无关。
 */
export const A1111_KNOWN_LORAS: string[] = [
  '1_fengge.safetensors',
  'AddMicroDetails_Anima_v1.safetensors',
  'AnimaB1-NP45iV2.safetensors',
  'FLUX_NSFW_Fix.safetensors',
  'KAN.safetensors',
  'Mystic-XXX-ZIT-V7.safetensors',
  'QingLuo IL V2.safetensors',
  'Qwen-Image-2.1 NSFW Image EditV3.safetensors',
  'RealisticSnapshot-Zimage-Turbov5.safetensors',
  'TheMilkMan_AnimaB_v01.safetensors',
  'add_detail.safetensors',
  'blowjob 02 v2_000011500.safetensors',
  'breastinclassBetter.safetensors',
  'dmd2_sdxl_4step_lora.safetensors',
  'glossy1_epoch17.safetensors',
  'lora.safetensors',
  'nipplediffusion-f2-klein-9b_v3.safetensors',
  'q7-sowxianzi--v2-0116.safetensors',
  'shirtliftv1.safetensors',
  'xiaoshazi.safetensors',
  'zoda_v3_anima.safetensors',
];

export function a1111Defaults(): A1111Settings {
  return {
    apiFlavor: 'a1111',
    // 原扩展默认 Nightmare 端口；标准 A1111/Forge 常见 7860，Metheus 用户可切方言。
    url: 'http://127.0.0.1:8820',
    auth: '',
    mode: 'server',
    model: '',
    sampler: 'DPM++ 2M SDE',
    scheduler: 'Karras',
    steps: 28,
    cfg: 6,
    qualityTags: '',
    negativePrompt: 'lowres, bad anatomy, worst quality, low quality',
    metheusAppendNegative: false,
    loraSpec: '',
    metheusLoraSpec: '',
    loraNames: [...A1111_KNOWN_LORAS],
    loraExtraNames: [],
    portraitSize: '832×1216',
    landscapeSize: '1216×832',
  };
}

/**
 * CFG 取值:0 是合法值(无引导/Turbo 一类),负数与非数字则回落默认。
 * 用 `||` 会把显式 0 吃掉,用 `Math.max(0,x)` 又会把 -5 悄悄变成 0 —— 两种都不对。
 */
function cfgValue(raw: unknown, fallback: number): number {
  const value = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? ''));
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.min(30, value);
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeA1111(raw: unknown, d: A1111Settings): A1111Settings {
  const r = (raw ?? {}) as Partial<Record<keyof A1111Settings, unknown>>;
  return {
    apiFlavor: normalizeA1111ApiFlavor(r.apiFlavor),
    url: text(r.url, d.url).trim() || d.url,
    auth: text(r.auth, d.auth).trim(),
    mode: normalizeA1111Mode(r.mode),
    model: text(r.model, d.model).trim(),
    sampler: text(r.sampler, d.sampler).trim(),
    // 老值 'Automatic' 与 A1111 的语义 'Normal' 是同一档,统一成后者,免得下拉里悬空
    scheduler: normalizeScheduler(text(r.scheduler, d.scheduler)),
    steps: Math.round(number(r.steps, d.steps, 1, 150)),
    // 显式 0 必须留住(真值判断会把 0 吃掉);只有缺值/负数/非法值才回落默认
    cfg: cfgValue(r.cfg, d.cfg),
    qualityTags: text(r.qualityTags, d.qualityTags),
    loraSpec: typeof r.loraSpec === 'string' ? r.loraSpec : d.loraSpec,
    metheusLoraSpec: typeof r.metheusLoraSpec === 'string' ? r.metheusLoraSpec : d.metheusLoraSpec,
    loraNames: Array.isArray(r.loraNames)
      ? r.loraNames.filter((n): n is string => typeof n === 'string' && !!n.trim())
      : d.loraNames,
    loraExtraNames: Array.isArray(r.loraExtraNames)
      ? r.loraExtraNames.filter((n): n is string => typeof n === 'string' && !!n.trim())
      : d.loraExtraNames,
    negativePrompt: text(r.negativePrompt, d.negativePrompt),
    metheusAppendNegative: typeof r.metheusAppendNegative === 'boolean'
      ? r.metheusAppendNegative
      : d.metheusAppendNegative,
    portraitSize: text(r.portraitSize, d.portraitSize) || d.portraitSize,
    landscapeSize: text(r.landscapeSize, d.landscapeSize) || d.landscapeSize,
  };
}

function normalizeScheduler(value: string): string {
  const v = value.trim();
  if (!v || /^automatic$/i.test(v) || /^normal$/i.test(v)) return 'Normal';
  return v;
}

const SERVER_BASE = '/api/sd';
/** 服务端没有 samplers 路由时的建议清单(Nightmare 只认模型家族里已有的那几支)。 */
export const A1111_SAMPLER_HINTS = [
  'DPM++ 2M SDE',
  'DPM++ 2M',
  'DPM++ 3M SDE',
  'DPM++ 3M',
  'DPM++ SDE',
  'Euler A',
  'Euler',
  'LCM',
];

/**
 * 调度器。Nightmare 没有 `/sdapi/v1/schedulers`(会 404),而它的采样器集合正是
 * 「采样器 × 调度器」这张矩阵(空 = Normal),所以这一格必须由前端给全,不能靠清单接口。
 */
export const A1111_SCHEDULER_HINTS = ['Normal', 'Karras', 'Exponential'];

/** 服务端清单与本机建议清单求并:建议表在前(它是标准 A1111 名),服务端多出来的追加在后。 */
export function mergeA1111Samplers(server: string[]): string[] {
  const extra = server.filter(s => s && !A1111_SAMPLER_HINTS.includes(s));
  return [...A1111_SAMPLER_HINTS, ...extra];
}

/**
 * Nightmare 的采样器矩阵:Nightmare 界面里采样器是 8 支、调度器 3 档的组合,
 * 而 `/sdapi/v1/samplers` 只回 8 支基底,调度器不会回来。面板据此把两格都摆满。
 */
export const A1111_SAMPLER_COMBOS = A1111_SAMPLER_HINTS.flatMap(base =>
  base === 'LCM' ? [base] : A1111_SCHEDULER_HINTS.map(sched => `${base} ${sched}`),
);

export function a1111Base(conn: A1111Settings): string {
  return conn.url.trim().replace(/\/+$/, '');
}

function apiAuthValue(conn: A1111Settings): string {
  return normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus' ? '' : conn.auth.trim();
}

function authHeader(conn: A1111Settings): Record<string, string> {
  const auth = apiAuthValue(conn);
  if (!auth) return {};
  // A1111 风格:`用户名:密码`;Nightmare 只取冒号后那段作令牌。
  try {
    return { Authorization: `Basic ${btoa(auth)}` };
  } catch {
    // 非 Latin1 字符会让 btoa 抛错;此时交由服务端按路径/无鉴权处理,不在这里编造凭据。
    return {};
  }
}

function serverHeaders(): Record<string, string> {
  try {
    const context = getContext();
    if (context && typeof context.getRequestHeaders === 'function') return context.getRequestHeaders();
  } catch {
    /* 取不到宿主头时用最小头,让同源路由照常工作 */
  }
  return { 'Content-Type': 'application/json' };
}

async function readError(response: Response, label: string): Promise<Error> {
  let detail = '';
  try {
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw) as { error?: unknown; detail?: unknown; message?: unknown };
      detail = String(parsed.error ?? parsed.detail ?? parsed.message ?? raw);
    } catch {
      detail = raw;
    }
  } catch {
    /* 读不出正文就算了 */
  }
  detail = detail.replace(/\s+/g, ' ').slice(0, 300);
  const tokenWords = /a token is needed|unauthorized|invalid token|\b401\b/i.test(detail);
  // Nightmare 的渲染锁:同一时刻只跑一个 run,第二个请求回 `already rendering (api)`。
  // 这不是错误配置,而是「上一张还在算」——单独标记,交给上层等它。
  const busy = /already rendering|the app is rendering|another generation is running|busy:\s*/i.test(detail);
  const hint =
    busy
      ? '服务端正在算上一张(渲染锁被占),已进入等待重试'
      : response.status === 401 || (response.status >= 500 && tokenWords)
        ? '令牌校验失败:检查 Nightmare 设置→高级→API 里的 token'
        : response.status === 404
          ? '接口不存在:确认地址与端口(Nightmare 为 8820)'
          : response.status === 409
            ? '服务端忙或模型不可用'
            : response.status === 501
              ? '当前宿主未实现该接口'
              : '';
  const error = new Error(
    `${label}失败(HTTP ${response.status})${hint ? ` · ${hint}` : ''}${detail ? ` · ${detail}` : ''}`,
  );
  (error as A1111Error).busy = busy;
  (error as A1111Error).status = response.status;
  return error;
}

interface Attempt {
  mode: A1111Mode;
  ok: boolean;
  error?: Error;
}

/** server 模式探测:同源 /api/sd/ping(空 200 即成功,不要强行解析 JSON)。 */
async function probeServer(conn: A1111Settings, signal?: AbortSignal): Promise<Response> {
  return fetch(`${SERVER_BASE}/ping`, {
    method: 'POST',
    headers: serverHeaders(),
    body: JSON.stringify({ url: a1111Base(conn), auth: apiAuthValue(conn) }),
    signal,
  });
}

/** direct 模式探测:A1111 用 options,Metheus 用健康检查。 */
async function probeDirect(conn: A1111Settings, signal?: AbortSignal): Promise<Response> {
  if (normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus') {
    return fetch(`${a1111Base(conn)}/health`, { headers: { Accept: 'application/json' }, signal });
  }
  return fetch(`${a1111Base(conn)}/sdapi/v1/options`, {
    headers: { Accept: 'application/json', ...authHeader(conn) },
    signal,
  });
}

/**
 * 解析出**真的能用**的传输模式。
 *
 * A1111-compatible 用户多半不知道酒馆跑在 TauriTavern 还是浏览器里,因此先试配置,
 * 再尝试另一种。Metheus 则严格尊重用户选定的同语义传输,避免被 WebView 策略
 * 误导切换或在生成后重复提交。
 */
async function resolveMode(conn: A1111Settings, signal?: AbortSignal): Promise<A1111Mode> {
  // Metheus v0.12.1 shares parse()/begin() between its SSE and A1111 JSON
  // routes. Honor the selected transport: TT's native proxy can reach local
  // HTTP even when Android's WebView cannot. Never resubmit via another route.
  if (normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus') {
    const mode = normalizeA1111Mode(conn.mode);
    const response = mode === 'server' ? await probeServer(conn, signal) : await probeDirect(conn, signal);
    if (!response.ok) throw await readError(response, `Metheus ${mode === 'server' ? '服务端转发' : '直连'}`);
    return mode;
  }
  const order: A1111Mode[] = conn.mode === 'direct' ? ['direct', 'server'] : ['server', 'direct'];
  const attempts: Attempt[] = [];
  for (const mode of order) {
    try {
      const response = mode === 'server' ? await probeServer(conn, signal) : await probeDirect(conn, signal);
      if (response.ok) return mode;
      attempts.push({ mode, ok: false, error: await readError(response, mode === 'server' ? '服务端转发' : '直连') });
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      attempts.push({ mode, ok: false, error: e as Error });
    }
  }
  const detail = attempts.map(a => `${a.mode === 'server' ? '代理' : '直连'}:${a.error?.message ?? '失败'}`).join(' | ');
  throw new Error(`连不上出图服务。${detail}`);
}

function extractNames(data: unknown): string[] {
  if (!Array.isArray(data)) return [];
  const names: string[] = [];
  for (const item of data) {
    if (typeof item === 'string') {
      // Nightmare 的 samplers 路由返回的是字符串化 JSON 数组的成员
      names.push(item);
      continue;
    }
    const rec = item as { value?: unknown; text?: unknown; title?: unknown; model_name?: unknown; name?: unknown };
    const name = rec.value ?? rec.title ?? rec.model_name ?? rec.name ?? rec.text;
    if (typeof name === 'string' && name) names.push(name);
  }
  return [...new Set(names)];
}

/** 拉模型清单。server 返回 `[{value,text}]`,direct 返回 `[{title,model_name}]`,两者都收。 */
export async function fetchA1111Models(conn: A1111Settings, signal?: AbortSignal): Promise<string[]> {
  const mode = await resolveMode(conn, signal);
  const response =
    mode === 'server'
      ? await fetch(`${SERVER_BASE}/models`, {
          method: 'POST',
          headers: serverHeaders(),
          body: JSON.stringify({ url: a1111Base(conn), auth: apiAuthValue(conn) }),
          signal,
        })
      : await fetch(`${a1111Base(conn)}/sdapi/v1/sd-models`, {
          headers: { Accept: 'application/json', ...authHeader(conn) },
          signal,
        });
  if (!response.ok) throw await readError(response, '读取模型列表');
  const text = await response.text();
  let data: unknown = [];
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('模型列表不是合法 JSON');
  }
  const names = extractNames(data);
  if (!names.length) throw new Error('服务端没有返回已安装模型');
  return names;
}

/** 拉采样器清单;拿不到就用建议清单,不让这一步挡住出图。 */
export async function fetchA1111Samplers(conn: A1111Settings, signal?: AbortSignal): Promise<string[]> {
  try {
    const mode = await resolveMode(conn, signal);
    const response =
      mode === 'server'
        ? await fetch(`${SERVER_BASE}/samplers`, {
            method: 'POST',
            headers: serverHeaders(),
            body: JSON.stringify({ url: a1111Base(conn), auth: apiAuthValue(conn) }),
            signal,
          })
        : await fetch(`${a1111Base(conn)}/sdapi/v1/samplers`, {
            headers: { Accept: 'application/json', ...authHeader(conn) },
            signal,
          });
    if (!response.ok) return [...A1111_SAMPLER_HINTS];
    return mergeA1111Samplers(extractNames(await response.json()));
  } catch {
    return [...A1111_SAMPLER_HINTS];
  }
}

export interface A1111TestResult {
  /** 实际可用的传输模式(可能与设置里选的不同,UI 应回显它)。 */
  mode: A1111Mode;
  models: string[];
  /** 服务端当前 checkpoint(读不到时为空串)。 */
  currentModel: string;
}

/** 「测试连接」:探活 + 拉模型;任何一步失败都抛出带原因的错误。 */
export async function testA1111Connection(conn: A1111Settings, signal?: AbortSignal): Promise<A1111TestResult> {
  const mode = await resolveMode(conn, signal);
  let models: string[] = [];
  const isMetheus = normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus';
  if (!isMetheus) {
    try {
      models = await fetchA1111Models(conn, signal);
    } catch (e) {
      // 4xx/5xx 是服务端的真实答复(典型:令牌不对),必须让用户看到;
      // 只有「宿主没有这条路由」(404/501)才当作没有模型清单,继续走完连通判定。
      const message = String((e as Error)?.message ?? '');
      if (!/HTTP (404|501)/.test(message)) throw e;
    }
  }
  let currentModel = '';
  if (mode === 'direct' && !isMetheus) {
    try {
      const response = await fetch(`${a1111Base(conn)}/sdapi/v1/options`, {
        headers: { Accept: 'application/json', ...authHeader(conn) },
        signal,
      });
      if (response.ok) {
        const data = (await response.json()) as { sd_model_checkpoint?: unknown };
        currentModel = typeof data.sd_model_checkpoint === 'string' ? data.sd_model_checkpoint : '';
      }
    } catch {
      /* 只是补充信息 */
    }
  }
  return { mode, models, currentModel };
}

export interface A1111GenInput {
  /** 正向 danbooru 短 tag。 */
  prompt: string;
  /** 自然语言补充(可空)。 */
  nl?: string;
  /** 本画面动态负面(可空)。 */
  negative?: string;
  seed: number;
  size: Orientation;
}

export interface A1111GenOutput {
  result: ComfyImageResult;
  seed: number;
  /** 实际下发的像素尺寸(服务端可能就近取整)。 */
  width: number;
  height: number;
  params: GenerationParams;
}

/**
 * LoRA 权重允许范围。
 *
 * 上界 2.0 与 Nightmare 的滑块一致(`LoraSpec.MAX`:过度驱动适配器是一种真实手法,
 * 不是错误);下界 0——负权重在 NPU 模板里会被量化成 0,等于关掉。
 */
export const A1111_LORA_MIN = 0;
export const A1111_LORA_MAX = 2;

export interface A1111LoraEntry {
  /** 文件名,可带或不带 `.safetensors`。 */
  name: string;
  weight: number;
}

/**
 * 解析 `loraSpec`(每行一条,`文件名@权重`)。
 *
 * 宽容度刻意做大:用户会从文件管理器复制名字,会带空格、逗号、全角@、甚至整行
 * 是注释。解析失败宁可跳过这一条,也不能把整行当成文件名塞进提示词——那会让
 * 模型把一串乱码当词编码。
 */
export function parseA1111Loras(spec: string | undefined): A1111LoraEntry[] {
  const out: A1111LoraEntry[] = [];
  for (const raw of String(spec ?? '').split(/[\n;]+/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    // 全角 @ / 冒号是中文输入法下的常见产物;`名@0.8` 与 `名:0.8` 都收
    const normalized = line.replace(/＠/g, '@').replace(/：/g, ':');
    const at = Math.max(normalized.lastIndexOf('@'), normalized.lastIndexOf(':'));
    const name = (at > 0 ? normalized.slice(0, at) : normalized).trim().replace(/^["'`]|["'`]$/g, '');
    if (!name) continue;
    const weightText = at > 0 ? normalized.slice(at + 1).trim() : '';
    const parsed = Number.parseFloat(weightText);
    const weight = Number.isFinite(parsed)
      ? Math.min(A1111_LORA_MAX, Math.max(A1111_LORA_MIN, parsed))
      : 1;
    out.push({ name, weight });
  }
  return out;
}

export interface MetheusLoraEntry {
  /** Name exactly as shown in Metheus's LoRA list (normally the model directory name). */
  name: string;
  /** Metheus API expresses the usual 0–2 weight as a percentage, with 100 meaning 1.0. */
  pct: number;
}

/** Convert the shared editable `name@weight` syntax to Metheus's dedicated `loras` field. */
export function parseMetheusLoras(spec: string | undefined): MetheusLoraEntry[] {
  return parseA1111Loras(spec).map(({ name, weight }) => ({ name, pct: Math.round(weight * 100) }));
}

export function formatMetheusLoras(spec: string | undefined): string {
  return parseMetheusLoras(spec)
    .map(({ name, pct }) => `${name}@${formatLoraWeight(pct / 100)}`)
    .join('\n');
}

/** 权重按两位小数渲染,免得出现 `1.0000000000000002` 这种串。 */
function formatLoraWeight(weight: number): string {
  const clamped = Math.min(A1111_LORA_MAX, Math.max(A1111_LORA_MIN, weight));
  return (Math.round(clamped * 100) / 100).toString();
}

/**
 * LoRA 下拉候选 = 内置已知清单 + 用户补充 + 已选中的。
 *
 * 排序按名字小写,便于在长清单里找;去重保证同一个文件不会出现两次(内置换行、
 * 用户又手动加了一遍是常见情况)。
 */
export function loraCandidates(conn: Pick<A1111Settings, 'loraNames' | 'loraExtraNames' | 'loraSpec'>): string[] {
  const seen = new Set<string>();
  for (const name of [...conn.loraNames, ...conn.loraExtraNames]) {
    const trimmed = name.trim();
    if (trimmed) seen.add(trimmed);
  }
  for (const entry of parseA1111Loras(conn.loraSpec)) seen.add(entry.name);
  return [...seen].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/**
 * 把 LoRA 清单渲染成提示词标签串:`<lora:name:0.8>, <lora:other:1>`。
 *
 * ⚠ 为什么是标签而不是请求体:
 * - A1111 协议没有标准 LoRA 字段,`alwayson_scripts` 各家实现不一;
 * - Nightmare 两条路径都认这组标签(`PromptLoras.kt`),会把它们从正文剥掉再编码,
 *   并把命中的文件并进节点的 `loras` 参数;
 * - 同一个字符串既能走 `/api/sd/generate` 代理,也能走 `/sdapi/v1/txt2img` 直连。
 */
export function formatA1111Loras(spec: string | undefined): string {
  return parseA1111Loras(spec)
    .map(entry => `<lora:${entry.name}:${formatLoraWeight(entry.weight)}>`)
    .join(', ');
}

/** 拼正向提示词:质量词前缀 + tag + 自然语言。 */
export function composeA1111Prompt(conn: A1111Settings, input: A1111GenInput): string {
  // LoRA 标签放最前:它们是控制项而不是画面描述,放尾部会被长 tag 串挤到
  // 77 token 窗口之外;Nightmare 会在编码前把它们剥掉,位置不影响画面词本身。
  const loras = formatA1111Loras(conn.loraSpec);
  return [loras, conn.qualityTags.trim(), input.prompt.trim(), (input.nl ?? '').trim()].filter(Boolean).join(', ');
}

export function composeA1111Negative(conn: A1111Settings, input: A1111GenInput): string {
  return [conn.negativePrompt.trim(), (input.negative ?? '').trim()].filter(Boolean).join(', ');
}

/** Metheus has no negative-conditioning field; append textual avoidance only by explicit opt-in. */
export function composeMetheusPrompt(conn: A1111Settings, input: A1111GenInput): string {
  const negative = conn.metheusAppendNegative ? composeA1111Negative(conn, input) : '';
  return [
    conn.qualityTags.trim(),
    input.prompt.trim(),
    (input.nl ?? '').trim(),
    negative ? `avoid: ${negative}` : '',
  ].filter(Boolean).join(', ');
}

/** 按方向取像素;解析不出时 832×1216 / 1216×832。 */
export function a1111Size(conn: A1111Settings, orientation: Orientation): ImageSize {
  const pair = { portraitSize: conn.portraitSize, landscapeSize: conn.landscapeSize };
  const parsed = parseSize(pickSize(pair, orientation));
  if (parsed) return parsed;
  return orientation === 'landscape' ? { width: 1216, height: 832 } : { width: 832, height: 1216 };
}

export function buildA1111Payload(conn: A1111Settings, input: A1111GenInput): Record<string, unknown> {
  const size = a1111Size(conn, input.size);
  if (normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus') {
    const payload: Record<string, unknown> = {
      prompt: composeMetheusPrompt(conn, input),
      steps: Math.min(150, Math.max(1, Math.round(conn.steps) || 28)),
      width: size.width,
      height: size.height,
      // Metheus uses the A1111 convention: a negative seed requests a random seed.
      seed: Number.isFinite(input.seed) && input.seed >= 0 ? Math.trunc(input.seed) : -1,
    };
    const loras = parseMetheusLoras(conn.metheusLoraSpec);
    // Omitting an empty list intentionally leaves the current Metheus UI LoRA selection alone.
    if (loras.length) payload.loras = loras;
    return payload;
  }

  const payload: Record<string, unknown> = {
    prompt: composeA1111Prompt(conn, input),
    negative_prompt: composeA1111Negative(conn, input),
    // 服务端会各自再夹一次(A1111 1..150、Nightmare 同样),这里先夹免得发出明显越界的值
    steps: Math.min(150, Math.max(1, Math.round(conn.steps) || 28)),
    cfg_scale: cfgValue(conn.cfg, 6),
    width: size.width,
    height: size.height,
    batch_size: 1,
    n_iter: 1,
    // <0 表示「服务端随机」,A1111 的口径就是 -1;不要悄悄改成 0(那是固定种子)
    seed: Number.isFinite(input.seed) && input.seed >= 0 ? Math.trunc(input.seed) : -1,
    save_images: false,
    send_images: true,
    do_not_save_samples: true,
    do_not_save_grid: true,
  };
  const sampler = conn.sampler.trim();
  const scheduler = conn.scheduler.trim();
  if (sampler) payload.sampler_name = sampler;
  // ⚠ LCM 不吃任何 sigma 调度(Nightmare 里 schedulesSupported('lcm') 为 false);
  // 硬塞 Karras 会让整支采样器失配、悄悄退回模型默认,所以直接发 Automatic。
  if (scheduler) payload.scheduler = /^lcm$/i.test(sampler) ? 'Automatic' : scheduler;
  // ⚠⚠ 只在**明确选了别的模型**时才发 override_settings。
  //
  // Nightmare 的 `ensureBackendFor` → `ensureBackend(want)` 会比较
  // `launchKeyFor(graph)` 与 `BackendProcess.launchedKey`:两者不等就重载后端
  // (模型要重新载入,Resident 的 QNN 上下文要重建)。而 A1111 的
  // `override_settings.sd_model_checkpoint` 正是喂给这条比较的。
  //
  // 于是「留空 = 用服务端当前模型」不是省事,而是**唯一能复用已载后端**的写法:
  // 发一个 override 出去,即使名字与当前模型完全相同,也会让 launchKey 参与比较,
  // 一次多余的换模型检查就落在每个请求的路径上。用户实测酒馆比 App 内慢约 1/3,
  // 主要就是这种每请求一次的模型归属判定 + 前端每 2s 轮询的配合开销。
  if (conn.model.trim()) {
    payload.override_settings = { sd_model_checkpoint: conn.model.trim() };
    payload.override_settings_restore_afterwards = true;
  }
  return payload;
}

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

/**
 * PNG 容器完整性校验(不解码像素)。
 *
 * 为什么值得写这么多:出图接口只要回一段能编成 base64 的东西,下游就会把它当图存进楼层、
 * 标成「完成」。截断的半张图在这里被放过去,用户看到的是坏图 + 成功记录 —— 比直接报错更糟。
 * 所以这里逐块验边界与 CRC、要求 IHDR 尺寸合法、至少一个 IDAT、并以 IEND 收尾且无尾随数据。
 */
export function assertPngBase64(base64: string, label: string): { width: number; height: number } {
  if (!base64 || typeof base64 !== 'string') throw new Error(`${label}:服务端没有返回图片数据`);
  const stripped = base64.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
  const raw = atob(stripped);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

  if (bytes.length < 8 + 25 + 12) throw new Error(`${label}:返回的图片数据过短,可能被截断`);
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE.charCodeAt(i)) {
      throw new Error(`${label}:返回的不是 PNG 图片(要 A1111 的完整 PNG base64,不是裸 RGB)`);
    }
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let idatSeen = 0;
  let ended = false;
  while (pos < bytes.length) {
    if (pos + 12 > bytes.length) throw new Error(`${label}:PNG 数据被截断(块头不完整)`);
    const length = u32(bytes, pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (!/^[A-Za-z]{4}$/.test(type)) throw new Error(`${label}:PNG 块类型非法`);
    if (length > 0x7fffffff || pos + 12 + length > bytes.length) {
      throw new Error(`${label}:PNG 数据被截断(${type} 块不完整)`);
    }
    const dataEnd = pos + 8 + length;
    if (crc32(bytes, pos + 4, dataEnd) !== u32(bytes, dataEnd)) {
      throw new Error(`${label}:PNG ${type} 块 CRC 校验失败`);
    }
    if (pos === 8) {
      if (type !== 'IHDR' || length !== 13) throw new Error(`${label}:PNG 首块不是合法 IHDR`);
      width = u32(bytes, pos + 8);
      height = u32(bytes, pos + 12);
      if (!(width > 0 && height > 0 && width <= 65535 && height <= 65535)) {
        throw new Error(`${label}:PNG IHDR 尺寸非法`);
      }
    } else if (type === 'IHDR') {
      throw new Error(`${label}:PNG 出现重复 IHDR`);
    }
    if (type === 'IDAT') idatSeen++;
    pos = dataEnd + 4;
    if (type === 'IEND') {
      if (length !== 0) throw new Error(`${label}:PNG IEND 块长度非 0`);
      ended = true;
      break;
    }
  }
  if (!idatSeen) throw new Error(`${label}:PNG 缺少 IDAT 图像数据`);
  if (!ended) throw new Error(`${label}:PNG 缺少 IEND 结束块(数据不完整)`);
  if (pos !== bytes.length) throw new Error(`${label}:PNG IEND 之后存在多余数据`);
  return { width, height };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

function appendBytes(target: number[], bytes: Uint8Array): void {
  for (const byte of bytes) target.push(byte);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(8 + data.length + 4);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(data, 8);
  const crc = crc32(bytes, 4, 8 + data.length);
  bytes[0] = (data.length >>> 24) & 0xff;
  bytes[1] = (data.length >>> 16) & 0xff;
  bytes[2] = (data.length >>> 8) & 0xff;
  bytes[3] = data.length & 0xff;
  bytes[8 + data.length] = (crc >>> 24) & 0xff;
  bytes[9 + data.length] = (crc >>> 16) & 0xff;
  bytes[10 + data.length] = (crc >>> 8) & 0xff;
  bytes[11 + data.length] = crc & 0xff;
  return bytes;
}

/** Convert Metheus Local Dream's raw RGB SSE payload into the PNG used by the host. */
function rgbBase64ToPngBase64(base64: string, width: number, height: number, label: string): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`${label}:RGB 尺寸非法`);
  }
  const raw = atob(base64.replace(/^data:[^;]+;base64,/i, ''));
  const expected = width * height * 3;
  if (raw.length !== expected) throw new Error(`${label}:RGB 图片数据长度与尺寸不符`);
  const scanlines = new Uint8Array((width * 3 + 1) * height);
  for (let row = 0; row < height; row++) {
    const source = row * width * 3;
    const target = row * (width * 3 + 1);
    scanlines[target] = 0;
    for (let index = 0; index < width * 3; index++) scanlines[target + 1 + index] = raw.charCodeAt(source + index);
  }
  const zlib: number[] = [0x78, 0x01];
  let offset = 0;
  while (offset < scanlines.length) {
    const length = Math.min(0xffff, scanlines.length - offset);
    const final = offset + length === scanlines.length ? 1 : 0;
    zlib.push(final, length & 0xff, (length >>> 8) & 0xff, (~length) & 0xff, ((~length) >>> 8) & 0xff);
    for (let index = 0; index < length; index++) zlib.push(scanlines[offset + index]);
    offset += length;
  }
  let a = 1;
  let b = 0;
  for (const byte of scanlines) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  zlib.push((b >>> 8) & 0xff, b & 0xff, (a >>> 8) & 0xff, a & 0xff);
  const ihdr = new Uint8Array(13);
  ihdr[0] = (width >>> 24) & 0xff; ihdr[1] = (width >>> 16) & 0xff; ihdr[2] = (width >>> 8) & 0xff; ihdr[3] = width & 0xff;
  ihdr[4] = (height >>> 24) & 0xff; ihdr[5] = (height >>> 16) & 0xff; ihdr[6] = (height >>> 8) & 0xff; ihdr[7] = height & 0xff;
  ihdr[8] = 8; ihdr[9] = 2;
  const png: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  appendBytes(png, pngChunk('IHDR', ihdr));
  appendBytes(png, pngChunk('IDAT', Uint8Array.from(zlib)));
  appendBytes(png, pngChunk('IEND', new Uint8Array()));
  return bytesToBase64(Uint8Array.from(png));
}

interface MetheusComplete {
  image?: unknown;
  format?: unknown;
  width?: unknown;
  height?: unknown;
  seed?: unknown;
}

function parseMetheusSse(text: string, label: string): MetheusComplete {
  const events = text.split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trim())
    .filter(Boolean);
  for (let index = events.length - 1; index >= 0; index--) {
    try {
      const event = JSON.parse(events[index]) as MetheusComplete & { type?: unknown; message?: unknown; error?: unknown };
      if (event.type === 'error') throw new Error(`${label}:${String(event.message ?? event.error ?? 'Metheus 生成失败')}`);
      if (event.type === 'complete') return event;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(`${label}:`)) throw error;
    }
  }
  throw new Error(`${label}:Metheus 没有返回 complete 图片事件`);
}

function parseSeed(info: unknown): number | null {
  let data = info;
  if (typeof info === 'string') {
    try {
      data = JSON.parse(info);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const rec = data as { seed?: unknown; all_seeds?: unknown };
  const seed = Array.isArray(rec.all_seeds) ? rec.all_seeds[0] : rec.seed;
  return typeof seed === 'number' && Number.isFinite(seed) ? seed : null;
}

/** readError 带出来的附加信息:是否撞上渲染锁、原始状态码。 */
interface A1111Error extends Error {
  busy?: boolean;
  status?: number;
}

function isBusy(error: unknown): boolean {
  return Boolean((error as A1111Error | undefined)?.busy);
}

/**
 * 撞上渲染锁时的等待策略(服务端一次出图可能几分钟,等待要给够)。
 * 做成可变对象是为了测试能把它压到毫秒级。
 */
export const a1111BusyPolicy = { waitMs: 240_000, pollMs: 2_000 };

export interface A1111WaitInfo {
  /** 已经等了多久(毫秒)。 */
  waitedMs: number;
  /** 锁的持有者:api / canvas / 未知。 */
  holder: string;
}

/** 等满也一直被占时抛这个,文案说清是谁在占、等了多久。 */
export class A1111BusyError extends Error {
  readonly waitedMs: number;
  readonly holder: string;
  constructor(holder: string, waitedMs: number, apiFlavor: A1111ApiFlavor = 'a1111') {
    const app = apiFlavor === 'metheus' ? 'Metheus' : 'Nightmare';
    const who = holder === 'canvas' ? `${app} 前台正在出一张` : '上一个请求还在算';
    super(`服务端一直占着渲染锁(${who}),等了 ${Math.round(waitedMs / 1000)} 秒仍未排上。等它出完再试,或去 ${app} 里停掉当前任务`);
    this.name = 'A1111BusyError';
    this.holder = holder;
    this.waitedMs = waitedMs;
  }
}

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError(signal));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 锁的持有者,从错误正文里取(`already rendering (api)`)。 */
function holderOf(error: unknown): string {
  const text = (error as Error | undefined)?.message ?? '';
  const match = text.match(/already rendering \(([^)]+)\)/i);
  if (match) return match[1];
  if (/another generation is running|busy:/i.test(text)) return 'api';
  return /the app is rendering/i.test(text) ? 'canvas' : '未知';
}

/** Direct Metheus requests need an explicit interrupt because aborting fetch may not stop inference. */
function interruptMetheus(conn: A1111Settings): void {
  void fetch(`${a1111Base(conn)}/sdapi/v1/interrupt`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  }).catch(() => {
    // The original request is already cancelled; interruption is best effort and must not mask it.
  });
}

/**
 * 本客户端的出图互斥。
 *
 * 为什么必须有:柏宝绘一次「出图」可能连出多张,用户也会连点,而 Nightmare 是硬锁——
 * 第二个请求直接 500`already rendering`,这不是失败而是撞车。串起来后自己的请求永不互撞。
 */
let renderTail: Promise<unknown> = Promise.resolve();

function serializeRender<T>(task: () => Promise<T>): Promise<T> {
  const run = renderTail.then(task, task);
  renderTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}


export async function generateA1111Image(
  conn: A1111Settings,
  input: A1111GenInput,
  signal?: AbortSignal,
  onWait?: (info: A1111WaitInfo) => void,
): Promise<A1111GenOutput> {
  return serializeRender(() => generateExclusively(conn, input, signal, onWait));
}

/**
 * 真正发请求:撞上渲染锁就退避重试,直到排上或等满。
 *
 * ⚠ 为什么重试是安全的:被 `already rendering` 拒掉的请求服务端一张图都没算(锁在进 run 之前就失败),
 * 重发不会重复出图。算到一半断开的则相反——服务端会算完并释放锁,于是下一轮自然排上。
 */
async function generateExclusively(
  conn: A1111Settings,
  input: A1111GenInput,
  signal?: AbortSignal,
  onWait?: (info: A1111WaitInfo) => void,
): Promise<A1111GenOutput> {
  const startedAt = Date.now();
  for (;;) {
    try {
      return await sendA1111Once(conn, input, signal);
    } catch (error) {
      if (!isBusy(error)) throw error;
      const waitedMs = Date.now() - startedAt;
      if (waitedMs >= a1111BusyPolicy.waitMs) {
        throw new A1111BusyError(holderOf(error), waitedMs, normalizeA1111ApiFlavor(conn.apiFlavor));
      }
      onWait?.({ waitedMs, holder: holderOf(error) });
      await sleep(a1111BusyPolicy.pollMs, signal);
    }
  }
}

async function sendA1111Once(
  conn: A1111Settings,
  input: A1111GenInput,
  signal?: AbortSignal,
): Promise<A1111GenOutput> {
  const payload = buildA1111Payload(conn, input);
  const mode = await resolveMode(conn, signal);
  const isMetheus = normalizeA1111ApiFlavor(conn.apiFlavor) === 'metheus';
  const isMetheusNative = isMetheus && mode === 'direct';
  const endpoint = mode === 'server'
    ? `${SERVER_BASE}/generate`
    : `${a1111Base(conn)}${isMetheusNative ? '/generate' : '/sdapi/v1/txt2img'}`;
  const init: RequestInit =
    mode === 'server'
      ? {
          method: 'POST',
          headers: serverHeaders(),
          body: JSON.stringify({ url: a1111Base(conn), auth: apiAuthValue(conn), ...payload }),
          signal,
        }
      : isMetheusNative
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
          body: JSON.stringify(payload),
          signal,
        }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeader(conn) },
          body: JSON.stringify(payload),
          signal,
        };

  if (signal?.aborted) throw abortError(signal);
  const onAbort = () => {
    if (isMetheusNative) interruptMetheus(conn);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let response: Response;
  let text: string;
  try {
    response = await fetch(endpoint, init);
    if (!response.ok) throw await readError(response, '出图');
    text = await response.text();
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  let base64 = '';
  let actualSeed: number | null = null;
  let imageDimensions: { width: number; height: number };
  if (isMetheusNative) {
    const event = parseMetheusSse(text, 'Metheus 出图');
    if (typeof event.image !== 'string') throw new Error('Metheus 出图:complete 事件缺少图片数据');
    const width = typeof event.width === 'number' ? Math.trunc(event.width) : 0;
    const height = typeof event.height === 'number' ? Math.trunc(event.height) : 0;
    if (event.format === 'rgb' || event.format === 'raw') {
      base64 = rgbBase64ToPngBase64(event.image, width, height, 'Metheus 出图');
    } else {
      base64 = event.image.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
    }
    actualSeed = typeof event.seed === 'number' && Number.isFinite(event.seed) ? event.seed : null;
    imageDimensions = assertPngBase64(base64, 'Metheus 出图');
  } else {
    let data: { images?: unknown; info?: unknown };
    try {
      data = JSON.parse(text) as { images?: unknown; info?: unknown };
    } catch {
      throw new Error('出图接口返回的不是合法 JSON');
    }
    const first = Array.isArray(data.images) ? data.images[0] : undefined;
    base64 = typeof first === 'string' ? first.replace(/^data:image\/[a-z+.-]+;base64,/i, '') : '';
    actualSeed = parseSeed(data.info);
    imageDimensions = assertPngBase64(base64, '出图');
  }

  const size = a1111Size(conn, input.size);
  actualSeed ??= input.seed;
  return {
    result: {
      url: `data:image/png;base64,${base64}`,
      filename: `${isMetheus ? 'metheus' : 'a1111'}-${Date.now()}.png`,
      format: 'png',
      // data URL 不需要释放
      revoke() {},
    },
    seed: actualSeed,
    width: isMetheus ? imageDimensions.width : size.width,
    height: isMetheus ? imageDimensions.height : size.height,
    params: isMetheus
      ? { mode: `metheus-${mode}`, steps: Math.round(conn.steps) }
      : {
          mode: mode === 'server' ? 'a1111-server' : 'a1111-direct',
          sampler: conn.sampler,
          scheduler: conn.scheduler,
          steps: Math.round(conn.steps),
          cfg: conn.cfg,
          baseModel: conn.model,
        },
  };
}
