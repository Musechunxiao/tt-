<script setup lang="ts">
import {
  A1111_LORA_MAX,
  A1111_LORA_MIN,
  loraCandidates,
  A1111_SAMPLER_HINTS,
  A1111_SCHEDULER_HINTS,
  fetchA1111Models,
  fetchA1111Samplers,
  formatA1111Loras,
  formatMetheusLoras,
  mergeA1111Samplers,
  parseA1111Loras,
  testA1111Connection,
} from '@/backends/a1111';
import Collapsible from '@/components/Collapsible.vue';
import Icon from '@/components/Icon.vue';
import { onSettingsReady, settings } from '@/state/settings';
import { computed, onMounted, ref } from 'vue';

/** 本渠道是否为当前出图渠道(drawer/设置页/页签徽标共用同一个开关)。 */
const inUse = computed(() => settings.defaultBackend === 'webui');
const conn = computed(() => settings.a1111);
const isMetheus = computed(() => conn.value.apiFlavor === 'metheus');
let lastApiFlavor = settings.a1111.apiFlavor;
let previousA1111Url = lastApiFlavor === 'a1111' ? settings.a1111.url : 'http://127.0.0.1:8820';
let previousMetheusUrl = lastApiFlavor === 'metheus' ? settings.a1111.url : 'http://127.0.0.1:8081';
// The app mounts before async settings hydration. Refresh the per-flavor address cache
// once stored settings have actually been applied, otherwise a first toggle after reload
// can mistake persisted Metheus settings for A1111 defaults.
onSettingsReady(() => {
  lastApiFlavor = settings.a1111.apiFlavor;
  if (lastApiFlavor === 'metheus') previousMetheusUrl = settings.a1111.url;
  else previousA1111Url = settings.a1111.url;
});

// 面板重建时从设置回填 LoRA 行；模型词缀预设已移除。
onMounted(() => {
  loraRows.value = parseA1111Loras(settings.a1111.loraSpec);
});

const testing = ref(false);
const testMessage = ref('');
const testOk = ref(false);
const loadingModels = ref(false);
const models = ref<string[]>([]);
/** 模型名过滤框:模型多时(几十上百个)直接在下拉里翻找不到,给一个即时筛选。 */
const modelFilter = ref('');
/** 模型清单的实际来源口径,给「只显示一部分」这类现象一个可见的原因。 */
const modelNote = ref('');
/** 过滤后的模型清单;过滤词为空时就是全量。 */
const visibleModels = computed(() => {
  const q = modelFilter.value.trim().toLowerCase();
  if (!q) return models.value;
  return models.value.filter(m => m.toLowerCase().includes(q));
});
const samplers = ref<string[]>([]);
/** 下拉选项:本机建议表打底,服务端清单并进来(空也能选全,拉失败不会只剩一项)。 */
const samplerOptions = computed(() => mergeA1111Samplers(samplers.value));
/** 实际生效的传输模式(可能与设置里选的不同:设置选了代理但没有宿主时会回落直连)。 */
const activeMode = ref('');

function setResult(ok: boolean, message: string) {
  testOk.value = ok;
  testMessage.value = message;
}

async function runTest() {
  if (testing.value) return;
  testing.value = true;
  setResult(false, '连接中…');
  try {
    const result = await testA1111Connection(conn.value);
    activeMode.value = result.mode;
    models.value = result.models;
    samplers.value = isMetheus.value ? [] : await fetchA1111Samplers(conn.value);
    const where = result.mode === 'server' ? '经酒馆服务端转发' : '页面直连';
    setResult(
      true,
      isMetheus.value
        ? `Metheus Local API 已连通(${where})`
        : `已连通(${where})${result.models.length ? `,读到 ${result.models.length} 个模型` : ''}${result.currentModel ? `,当前:${result.currentModel}` : ''}`,
    );
    modelNote.value = isMetheus.value
      ? 'Metheus 的当前模型由 Metheus App 选择；模型清单返回的显示名不能安全用于切换模型。'
      : result.models.length
        ? `共 ${result.models.length} 个；服务端只会报告当前可用模型。`
        : '服务端没有返回可用模型；先在服务端安装或选择模型，再刷新清单。';
  } catch (e) {
    setResult(false, (e as Error)?.message ?? '连接失败');
  } finally {
    testing.value = false;
  }
}

async function loadModels() {
  if (loadingModels.value) return;
  loadingModels.value = true;
  setResult(false, '正在读取模型…');
  try {
    const list = await fetchA1111Models(conn.value);
    models.value = list;
    samplers.value = await fetchA1111Samplers(conn.value);
    modelNote.value = `共 ${list.length} 个；服务端只会报告当前可用模型。`;
    setResult(true, `读到 ${list.length} 个模型`);
  } catch (e) {
    setResult(false, (e as Error)?.message ?? '读取失败');
  } finally {
    loadingModels.value = false;
  }
}

/* ------------------------------- LoRA ------------------------------- */

/**
 * LoRA 行编辑模型。
 *
 * 敲文件名——敲错一个字符，A1111 兼容服务可能会忽略它；候选项让用户能复用此前用过的名称。
 */
interface LoraRow { name: string; weight: number }
const loraRows = ref<LoraRow[]>([]);
/** 只在面板里提示,不写进设置:它描述刚才那次解析的结果。 */
const loraNote = ref('');

/** 行 → 设置。只在行真的变过时调用,避免来回覆盖用户手写的格式。 */
function commitLoraRows() {
  settings.a1111.loraSpec = loraRows.value
    .filter(r => r.name.trim())
    .map(r => `${r.name.trim()}@${r.weight}`)
    .join('\n');
}
function addLoraRow() {
  loraRows.value = [...loraRows.value, { name: '', weight: 1 }];
}
function removeLoraRow(index: number) {
  loraRows.value = loraRows.value.filter((_, i) => i !== index);
  commitLoraRows();
}
function setLoraName(index: number, name: string) {
  const rows = [...loraRows.value];
  if (!rows[index]) return;
  rows[index] = { ...rows[index], name };
  loraRows.value = rows;
  commitLoraRows();
}
function setLoraWeight(index: number, weight: number) {
  const rows = [...loraRows.value];
  if (!rows[index]) return;
  const clamped = Math.min(A1111_LORA_MAX, Math.max(A1111_LORA_MIN, Number.isFinite(weight) ? weight : 1));
  rows[index] = { ...rows[index], weight: clamped };
  loraRows.value = rows;
  commitLoraRows();
}
/** 实际会发给服务端的标签串,展示出来让用户能核对(含拼错的名字)。 */
const loraPreview = computed(() => formatA1111Loras(settings.a1111.loraSpec));

/**
 * LoRA 文件候选。
 *
 * ⚠⚠ Nightmare 的 HTTP 接口**没有**列 LoRA 的路由(`list_loras` 只存在于它给自家 agent
 * 的工具集,`/sdapi/v1/*` 只答 txt2img / sd-models / options / samplers / progress,
 * `/models` 只回 checkpoint)。所以这里列不出「服务端装了哪些 LoRA」,只能:
 * 1. 给一个自由输入框(用户从文件管理器抄文件名);
 * 2. 把历史上用过的名字记下来当候选(见 `knownLoraNames`)。
 * 不假装能读到一个我们读不到的东西。
 */
const loraOptions = computed(() => loraCandidates(settings.a1111));

/** 把一个新名字加进「补充候选」,之后就能在下拉里选它。 */
const loraNewName = ref('');
function addLoraName() {
  const name = loraNewName.value.trim();
  if (!name) return;
  if (!settings.a1111.loraExtraNames.includes(name) && !settings.a1111.loraNames.includes(name)) {
    settings.a1111.loraExtraNames = [...settings.a1111.loraExtraNames, name];
  }
  loraNewName.value = '';
}
function removeLoraName(name: string) {
  settings.a1111.loraExtraNames = settings.a1111.loraExtraNames.filter(n => n !== name);
}

/** 传输模式切换时把「上次的测试结果」作废,免得旧结论误导。 */
function clearTest() {
  activeMode.value = '';
  testMessage.value = '';
  testOk.value = false;
}

/** Keep the two API dialects' address fields independent despite sharing one stored URL. */
function onApiFlavorChange() {
  const current = settings.a1111.url;
  if (isMetheus.value && lastApiFlavor === 'a1111') {
    previousA1111Url = current;
    settings.a1111.url = previousMetheusUrl;
  } else if (!isMetheus.value && lastApiFlavor === 'metheus') {
    previousMetheusUrl = current;
    settings.a1111.url = previousA1111Url;
  }
  lastApiFlavor = settings.a1111.apiFlavor;
  clearTest();
}
</script>

<template>
  <div class="panel">
    <p class="bbi-page-intro">
      <template v-if="isMetheus">
        Metheus Local API 的窄兼容模式：仅单图 txt2img；手机同机推荐「酒馆服务端转发」。模型与采样设置在 Metheus App 中选择。
      </template>
      <template v-else>
        A1111 兼容服务（如 A1111、Forge、reForge）的 <code>/sdapi/v1</code> 接口。手机同机推荐用「酒馆服务端转发」,由宿主代发请求,
        不受浏览器明文限制与跨域影响。
      </template>
    </p>

    <div class="bbi-sections">
      <Collapsible title="配置" :open="true">
        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">API 方言</span>
          </div>
          <select class="bbi-input bbi-select" v-model="settings.a1111.apiFlavor" @change="onApiFlavorChange">
            <option value="a1111">A1111-compatible API</option>
            <option value="metheus">Metheus Local API</option>
          </select>
          <p v-if="isMetheus" class="bbi-field-hint">
            只发送提示词、尺寸、步数、种子和可选 LoRA；不会发送 A1111 的 CFG、采样器、调度器或模型覆盖字段。
            服务端转发使用 Metheus 的 <code>/sdapi/v1/txt2img</code>，页面直连使用原生 <code>/generate</code> SSE。
            Metheus → Settings → Local picture API 需先开启。127.0.0.1 同机使用不需要开启 LAN。
          </p>
          <p v-else class="bbi-field-hint">
            MOSS 提示词规范不会加到此方言；需要 Metheus/MOSS 时请选择 Metheus Local API。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">服务地址</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="settings.a1111.url"
            :placeholder="isMetheus ? 'http://127.0.0.1:8081' : 'http://127.0.0.1:8820'"
            spellcheck="false"
            @input="clearTest"
          />
          <p class="bbi-field-hint">
            <template v-if="isMetheus">Metheus 默认监听 127.0.0.1:8081。跨设备访问需在 Metheus 开 LAN（无认证，风险较高）。</template>
            <template v-else>Nightmare 默认 8820；标准 A1111/Forge 常见 7860。跨设备时填服务端主机的局域网 IP。</template>
          </p>
        </div>

        <div v-if="!isMetheus" class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">认证(用户名:令牌)</span>
          </div>
          <input
            class="bbi-input"
            type="password"
            v-model="settings.a1111.auth"
            placeholder="用户名:服务端令牌（若有）"
            spellcheck="false"
            autocomplete="off"
            @input="clearTest"
          />
          <p class="bbi-field-hint">
            冒号前的用户名任意,冒号后必须是服务端令牌;不鉴权的 A1111 可以留空。
          </p>
        </div>

        <div class="bbi-field">
          <p class="bbi-field-hint">
            选择 Metheus Local API 时，自动提示词会使用专门的 MOSS-Image 规范；选择 NAI 渠道时只读取 NAI 自己的规范。
            两套提示词协议相互隔离。MOSS 普通画面优先用连贯 caption；官方实验性 Layout JSON 尚未接入自动配图协议。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">传输方式</span>
          </div>
          <select class="bbi-input bbi-select" v-model="settings.a1111.mode" @change="clearTest">
            <option value="server">酒馆服务端转发 /api/sd(手机推荐)</option>
            <option value="direct">{{ isMetheus ? '页面直连 /generate SSE' : '页面直连 /sdapi/v1' }}</option>
          </select>
          <p v-if="isMetheus" class="bbi-field-hint">
            TT Android 正式版可能拦截页面直连的明文 HTTP，手机同机优先用服务端转发；不会自动切换传输方式或重复提交出图。
            两条接口在 Metheus v0.12.1 共用生成与内容策略；其他版本需确认接口支持。
          </p>
          <p v-else class="bbi-field-hint">
            选「直连」需要服务端允许浏览器页面访问(跨域),且宿主放行明文 http;连不上时会自动再试另一种方式。
          </p>
        </div>

        <div class="conn-actions">
          <span v-if="inUse" class="conn-inuse"><Icon name="check" :size="13" /> 当前出图渠道</span>
          <button v-else class="bbi-btn conn-use" type="button" @click="settings.defaultBackend = 'webui'">
            使用此渠道出图
          </button>
          <span
            v-if="testMessage"
            class="test-result"
            :class="testOk ? 'is-ok' : 'is-bad'"
          >{{ testOk ? '✔' : '✘' }} {{ testMessage }}</span>
          <button class="bbi-btn bbi-btn-primary" type="button" :disabled="testing" @click="runTest">
            {{ testing ? '连接中…' : '测试连接' }}
          </button>
        </div>
      </Collapsible>

      <Collapsible title="出图参数" :open="false">
        <div class="be-grid">
          <div v-if="isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">模型与采样</span>
            </div>
            <p class="bbi-field-hint">
              在 Metheus App 当前屏幕选择底模与采样设置。Metheus 的模型清单只反映当前选择，且显示名不能用于安全切换模型；
              柏宝绘不会覆盖模型、CFG、采样器或调度器。
            </p>
          </div>

          <div v-else class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">模型(Checkpoint)</span>
            </div>
            <div class="field-row">
              <input
                class="bbi-input"
                type="text"
                v-model="modelFilter"
                placeholder="按名字过滤…"
                spellcheck="false"
              />
              <button class="bbi-btn" type="button" :disabled="loadingModels" @click="loadModels">
                {{ loadingModels ? '读取中…' : '刷新' }}
              </button>
            </div>
            <select class="bbi-input bbi-select" v-model="settings.a1111.model">
              <option value="">用服务端当前模型</option>
              <option v-for="m in visibleModels" :key="m" :value="m">{{ m }}</option>
              <!-- 拉不到清单时保留用户已填的值,避免下拉把它吞掉 -->
              <option
                v-if="settings.a1111.model && !models.includes(settings.a1111.model)"
                :value="settings.a1111.model"
              >{{ settings.a1111.model }}</option>
            </select>
            <p v-if="modelFilter.trim()" class="bbi-field-hint">
              过滤「{{ modelFilter.trim() }}」:{{ visibleModels.length }} / {{ models.length }} 个。
            </p>
            <p v-if="modelNote" class="bbi-field-hint">{{ modelNote }}</p>
            <p class="bbi-field-hint">
              选具体模型时每次请求都会带上 checkpoint 覆盖；留空则使用服务端当前模型。
            </p>
            <p class="bbi-field-hint">
              ⚠ <b>留空更快</b>：填了具体模型，每个请求都会带一次换模型判定，与后端已加载的模型不一致时
              服务端可能需要切换或重新加载模型，导致出图变慢。只需沿用当前已选模型时，这里留空即可。
            </p>
          </div>

          <div v-if="isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">Metheus LoRA</span>
            </div>
            <textarea
              class="bbi-input"
              rows="3"
              v-model="settings.a1111.metheusLoraSpec"
              placeholder="LoRA 目录名@权重，例如：my-lora@1.0"
              spellcheck="false"
            />
            <p class="bbi-field-hint">
              每行一项，填写 Metheus App LoRA 列表里的目录名，不是 .safetensors 文件名；权重 0–2，1.0 会转换成 API 的 100%。
              留空时沿用 Metheus App 当前屏幕上的 LoRA。API 不提供可用的 LoRA 清单，目录名需手动核对。
            </p>
            <p v-if="formatMetheusLoras(settings.a1111.metheusLoraSpec)" class="bbi-field-hint">
              实际发送：<code>{{ formatMetheusLoras(settings.a1111.metheusLoraSpec) }}</code>
            </p>
          </div>

          <div v-else class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">LoRA</span>
              <button class="bbi-btn bbi-btn-sm" type="button" @click="addLoraRow">+ 加一条</button>
            </div>
            <p v-if="!loraRows.length" class="bbi-field-hint">
              尚未添加 LoRA；可在下方按服务端要求填写 LoRA 名称。
            </p>
            <div v-for="(row, index) in loraRows" :key="index" class="field-row">
              <!--
                下拉优先提供曾经使用或手动添加的名字；文件名必须与服务端 LoRA 名称一致。
              -->
              <select
                class="bbi-input bbi-select"
                :value="row.name"
                @change="setLoraName(index, ($event.target as HTMLSelectElement).value)"
              >
                <option value="">选一个 LoRA…</option>
                <option v-for="n in loraOptions" :key="n" :value="n">{{ n }}</option>
                <!-- 已选但不在候选里的名字(手改过设置)保留,否则下拉会把它吞掉 -->
                <option v-if="row.name && !loraOptions.includes(row.name)" :value="row.name">{{ row.name }}</option>
              </select>
              <input
                class="bbi-input bbi-input-num"
                type="number"
                :min="A1111_LORA_MIN"
                :max="A1111_LORA_MAX"
                step="0.05"
                :value="row.weight"
                @change="setLoraWeight(index, Number(($event.target as HTMLInputElement).value))"
              />
              <button class="bbi-icon-mini" type="button" title="删掉这条" @click="removeLoraRow(index)"><Icon name="close" /></button>
            </div>
            <p v-if="loraRows.length" class="bbi-field-hint">
              名字要和服务端 LoRA 目录里的文件名一致（可省略 <code>.safetensors</code>）；权重 0–2，1 为原强度。
            </p>
            <p v-if="loraPreview" class="bbi-field-hint">
              实际下发：<code>{{ loraPreview }}</code>
            </p>
            <p class="bbi-field-hint">
              只有支持 LoRA 的服务端模型才会应用这些设置。名称写错时可能被服务端静默忽略，请用上面「实际下发」内容核对。
            </p>
            <div class="field-row">
              <input
                class="bbi-input"
                type="text"
                v-model="loraNewName"
                placeholder="装了新 LoRA？把文件名加进候选"
                spellcheck="false"
                @keydown.enter="addLoraName"
              />
              <button class="bbi-btn" type="button" :disabled="!loraNewName.trim()" @click="addLoraName">加进候选</button>
            </div>
            <p v-if="settings.a1111.loraExtraNames.length" class="bbi-field-hint">
              自己补充的候选（点名字可移除）：
              <button
                v-for="n in settings.a1111.loraExtraNames"
                :key="n"
                class="bbi-chip"
                type="button"
                :title="`移除 ${n}`"
                @click="removeLoraName(n)"
              >{{ n }} ×</button>
            </p>
            <p class="bbi-field-hint">
              候选来自历史选择与用户手动补充；当前 API 不提供可通用读取的 LoRA 清单，新 LoRA 名称需手动添加。
            </p>
          </div>

          <div v-if="!isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">采样器</span>
            </div>
            <select class="bbi-input bbi-select" v-model="settings.a1111.sampler">
              <option value="">用模型默认采样器</option>
              <option v-for="s in samplerOptions" :key="s" :value="s">{{ s }}</option>
              <option
                v-if="settings.a1111.sampler && !samplerOptions.includes(settings.a1111.sampler)"
                :value="settings.a1111.sampler"
              >{{ settings.a1111.sampler }}(自定义)</option>
            </select>
            <p class="bbi-field-hint">
              服务端没有这支采样器时会自动保留原设置,不会报错;LCM 不吃调度器,选它时调度器会按 Automatic 发。
            </p>
          </div>

          <div v-if="!isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">调度器</span>
            </div>
            <select class="bbi-input bbi-select" v-model="settings.a1111.scheduler">
              <option v-for="s in A1111_SCHEDULER_HINTS" :key="s" :value="s">{{ s }}</option>
            </select>
            <p class="bbi-field-hint">
              采样器与调度器分别设置；服务端没有完整调度器清单时，本面板会补充常用候选项。
            </p>
          </div>

          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">步数</span>
            </div>
            <input class="bbi-input" type="number" min="1" max="150" step="1" v-model.number="settings.a1111.steps" />
          </div>

          <div v-if="!isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">CFG Scale</span>
            </div>
            <input class="bbi-input" type="number" min="0" max="30" step="0.1" v-model.number="settings.a1111.cfg" />
            <p class="bbi-field-hint">Turbo / LCM 一类模型常配 1–2;允许 0。</p>
          </div>
        </div>
      </Collapsible>

      <Collapsible title="尺寸与提示词" :open="false">
        <div class="be-grid">
          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">竖屏尺寸</span>
            </div>
            <input class="bbi-input" type="text" v-model="settings.a1111.portraitSize" placeholder="832×1216" spellcheck="false" />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">横屏尺寸</span>
            </div>
            <input class="bbi-input" type="text" v-model="settings.a1111.landscapeSize" placeholder="1216×832" spellcheck="false" />
          </div>
          <p class="bbi-field-hint">
            <template v-if="isMetheus">尺寸会传给 Metheus；最终像素尺寸可能按所选模型要求调整。</template>
            <template v-else>A1111 兼容服务可能按模型支持范围调整尺寸。</template>
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">提示词前缀（可选）</span>
          </div>
          <input class="bbi-input" type="text" v-model="settings.a1111.qualityTags" placeholder="可留空；只填希望每张图都追加的稳定要求" spellcheck="false" />
          <p class="bbi-field-hint">
            <template v-if="isMetheus">拼在每张 MOSS prompt 最前面；MOSS 没有必须添加的质量词，通常留空或只放少量确实需要的要求。</template>
            <template v-else>拼在每张图的正向 prompt 最前面。</template>
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">{{ isMetheus ? '负面提示（可选 best-effort）' : '默认负面提示词' }}</span>
          </div>
          <input class="bbi-input" type="text" v-model="settings.a1111.negativePrompt" placeholder="lowres, bad anatomy, worst quality, low quality" spellcheck="false" />
          <p v-if="isMetheus" class="bbi-field-hint">
            Metheus 没有独立负面 conditioning；默认不把这段文字合入 prompt，以保证手写提示词与 Metheus 原生输入一致。
          </p>
          <p v-else class="bbi-field-hint">会与每个画面的动态负面词合并。</p>
          <label v-if="isMetheus" class="bbi-checkbox-row">
            <input type="checkbox" v-model="settings.a1111.metheusAppendNegative" />
            <span>将面板/画面 negative 作为 <code>avoid: …</code> 文字追加（会改变正向 prompt）</span>
          </label>
        </div>
      </Collapsible>
    </div>
  </div>
</template>

<style scoped>
.be-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0 12px;
}
@media (max-width: 640px) {
  .be-grid {
    grid-template-columns: 1fr;
  }
}
.conn-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.conn-inuse {
  margin-right: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--bbi-accent);
}
.bbi-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.45;
}
.conn-use {
  margin-right: auto;
}
.test-result {
  font-size: 12px;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.test-result.is-ok {
  color: var(--bbi-accent);
}
.test-result.is-bad {
  color: var(--bbi-danger);
}
.field-row {
  display: flex;
  gap: 8px;
}
.field-row .bbi-select {
  flex: 1;
  min-width: 0;
}
</style>
