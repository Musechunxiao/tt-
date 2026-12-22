<script setup lang="ts">
import {
  A1111_LORA_MAX,
  A1111_LORA_MIN,
  loraCandidates,
  speedPresetsFor,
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
import {
  ANIMA_PROMPT_PRESETS,
  NIGHTMARE_SIZES,
  SDXL_PROMPT_PRESETS,
  SDXL_SIZES,
  SDXL_TAG_PROMPT_PRESETS,
  animaPresetById,
  nightmareSizePair,
  sdxlPresetById,
  sdxlSizePair,
  sdxlTagPresetById,
} from '@/backends/animaPrompt';
import Collapsible from '@/components/Collapsible.vue';
import Icon from '@/components/Icon.vue';
import { settings } from '@/state/settings';
import { computed, onMounted, ref } from 'vue';

/** 本渠道是否为当前出图渠道(drawer/设置页/页签徽标共用同一个开关)。 */
const inUse = computed(() => settings.defaultBackend === 'webui');
const conn = computed(() => settings.a1111);
const isMetheus = computed(() => conn.value.apiFlavor === 'metheus');

// 面板重建时从设置回填 LoRA 行(与套词/画幅同一口径:值存在设置里,不靠 ref 记住)
onMounted(() => syncLoraRowsFromSettings());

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
        ? `共 ${result.models.length} 个。Nightmare 只把「已安装」的模型报给 A1111 接口:模型页里没下载完或缺少必需文件的不会出现在这里。`
        : '服务端没有返回已安装模型。先在 Nightmare 的模型页装好一个,再点刷新。';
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
    modelNote.value = `共 ${list.length} 个。Nightmare 只把「已安装」的模型报给 A1111 接口:模型页里没下载完或缺少必需文件的不会出现在这里。`;
    setResult(true, `读到 ${list.length} 个模型`);
  } catch (e) {
    setResult(false, (e as Error)?.message ?? '读取失败');
  } finally {
    loadingModels.value = false;
  }
}

/** 当前底模族决定用哪套词、哪套尺寸、哪份规范。 */
const family = computed(() => settings.a1111.family);
/** 写实向 SDXL:吃连贯短句。动漫向 SDXL 与 Anima 都是 tag 串,所以不能合成一个 isSdxl 判断。 */
/** 当前族可用的步数/CFG 预设;切换即写入 settings,不做隐藏状态。 */
const speedPresets = computed(() => speedPresetsFor(family.value));
function applySpeed(presetId: string) {
  const preset = speedPresets.value.find(p => p.id === presetId);
  if (!preset) return;
  settings.a1111.steps = preset.steps;
  settings.a1111.cfg = preset.cfg;
}

const isSdxl = computed(() => family.value === 'sdxl');
const isSdxlTag = computed(() => family.value === 'sdxl_tag');
/** 尺寸桶:两种 SDXL 共用,Anima 单独一套。 */
const isSdxlSize = computed(() => isSdxl.value || isSdxlTag.value);
const promptPresets = computed(() =>
  isSdxlTag.value ? SDXL_TAG_PROMPT_PRESETS : isSdxl.value ? SDXL_PROMPT_PRESETS : ANIMA_PROMPT_PRESETS,
);
const sizePresets = computed(() => (isSdxlSize.value ? SDXL_SIZES : NIGHTMARE_SIZES));

/* ------------------------------- LoRA ------------------------------- */

/**
 * LoRA 行编辑模型。
 *
 * ⚠ 不直接把文本框当唯一入口:用户要从「Lora 文件夹里有哪些文件」选,而不是凭记忆
 * 敲文件名——敲错一个字符,Nightmare 会当它没记录(`PromptLoras.resolve` 找不到就跳过),
 * 你只会看到一张「没加速」的图,且没有任何报错。
 */
interface LoraRow { name: string; weight: number }
const loraRows = ref<LoraRow[]>([]);
/** 只在面板里提示,不写进设置:它描述刚才那次解析的结果。 */
const loraNote = ref('');

/** 设置里的 loraSpec → 行。挂载时读一次,切族/切模型都不清空(用户设的清单要留着)。 */
function syncLoraRowsFromSettings() {
  loraRows.value = parseA1111Loras(settings.a1111.loraSpec);
}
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

/**
 * 两个下拉的选中值**从设置里读**,不用本地 ref。
 *
 * ⚠ 原先用 ref 存:面板一关一开、切页签、KeepAlive 失效都会重建组件,ref 归零,
 * 下拉就弹回「选一套…」——用户会以为自己的选择丢了。
 * 现在值的来源是 settings.a1111.presetId/sizeId(点选时写入),组件重建也照旧。
 * 查不到(比如切了族、id 属于另一张表)就当没选过,不显示一个不存在的选项。
 */
const promptPreset = computed(() => {
  const id = settings.a1111.presetId;
  if (!id) return '';
  return promptPresets.value.some(p => p.id === id) ? id : '';
});
const sizePreset = computed(() => {
  const id = settings.a1111.sizeId;
  if (!id) return '';
  return sizePresets.value.some(s2 => s2.id === id) ? id : '';
});
// 提示语是本地态:它描述「刚才点的那一套」,重建后没有意义,归零即可。
const presetNote = ref('');

/** 拉取一套基础正负面词。会覆盖同名两栏,其余设置不动。 */
function applyPreset(id: string) {
  const preset = isSdxlTag.value ? sdxlTagPresetById(id) : isSdxl.value ? sdxlPresetById(id) : animaPresetById(id);
  if (!preset) {
    // 「选一套…」占位项:只清掉记住的 id,不动已写入的词(清空就等于替用户删内容)
    settings.a1111.presetId = '';
    presetNote.value = '';
    return;
  }
  settings.a1111.qualityTags = preset.positive;
  settings.a1111.negativePrompt = preset.negative;
  settings.a1111.presetId = id;
  presetNote.value = preset.note;
}

/** 拉取一组常见画幅,同时写竖屏与横屏。 */
function applySize(id: string) {
  const pair = isSdxlSize.value ? sdxlSizePair(id) : nightmareSizePair(id);
  if (!pair) {
    settings.a1111.sizeId = '';
    return;
  }
  settings.a1111.portraitSize = pair.portraitSize;
  settings.a1111.landscapeSize = pair.landscapeSize;
  settings.a1111.sizeId = id;
}

/**
 * 切族时清掉记住的 id:anima 的 `gufeng` 在 SDXL 表里不存在,留着会让下拉显示
 * 「选一套…」而内部还挂着一个查不到的 id。已写入的正负面词不动——那是用户的内容。
 */
function onFamilyChange() {
  settings.a1111.presetId = '';
  settings.a1111.sizeId = '';
  presetNote.value = '';
}

/** 传输模式切换时把「上次的测试结果」作废,免得旧结论误导。 */
function clearTest() {
  activeMode.value = '';
  testMessage.value = '';
  testOk.value = false;
}

/** Only replace the built-in default address; preserve any custom host the user entered. */
function onApiFlavorChange() {
  const current = settings.a1111.url.trim().replace(/\/+$/, '');
  if (isMetheus.value && (!current || current === 'http://127.0.0.1:8820')) {
    settings.a1111.url = 'http://127.0.0.1:8081';
  } else if (!isMetheus.value && current === 'http://127.0.0.1:8081') {
    settings.a1111.url = 'http://127.0.0.1:8820';
  }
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
        A1111 / Forge / reForge / Nightmare 的 <code>/sdapi/v1</code> 接口。手机同机推荐用「酒馆服务端转发」,由宿主代发请求,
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
            <option value="a1111">A1111 / Forge / reForge / Nightmare</option>
            <option value="metheus">Metheus Local API</option>
          </select>
          <p v-if="isMetheus" class="bbi-field-hint">
            只发送提示词、尺寸、步数、种子和可选 LoRA；不会发送 A1111 的 CFG、采样器、调度器或模型覆盖字段。
            Metheus → Settings → Local picture API 需先开启。127.0.0.1 同机使用不需要开启 LAN。
          </p>
          <p v-else class="bbi-field-hint">
            Metheus 只实现部分 A1111 请求字段；选择它会启用专用的精简载荷，不会影响其他 A1111 服务器。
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
            <template v-else>Nightmare 固定 8820;A1111/Forge 常见 7860。跨设备时填手机的局域网 IP。</template>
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
            placeholder="tavern:在 Nightmare 设置→高级→API 里复制"
            spellcheck="false"
            autocomplete="off"
            @input="clearTest"
          />
          <p class="bbi-field-hint">
            冒号前的用户名任意,冒号后必须是服务端令牌;不鉴权的 A1111 可以留空。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">底模族</span>
          </div>
          <select class="bbi-input bbi-select" v-model="settings.a1111.family" @change="onFamilyChange">
            <option value="anima">Anima · danbooru tag 模型</option>
            <option value="sdxl_tag">动漫 SDXL · Illustrious / Pony / NoobAI</option>
            <option value="sdxl">写实 SDXL · Juggernaut / RealVis / CyberRealistic</option>
          </select>
          <p class="bbi-field-hint">
            决定自动 tag 用哪份规范，以及下面给哪套基础词与画幅。
          </p>
          <p class="bbi-field-hint">
            <b>SDXL 有两种，词形相反，别选错</b>：
            <br />· <b>动漫 SDXL</b>（Illustrious / Pony / NoobAI / Animagine）是 danbooru tag 训练的，
            吃 <b>tag 串 + 质量词</b>（masterpiece 系、Pony 的 score_9 系）。
            <br />· <b>写实 SDXL</b>（Juggernaut / RealVis / CyberRealistic）是 caption 训练的，
            吃<b>连贯英文短句</b>，负面要短、非方图靠裁切（主体别贴边）。
            <br />· <b>Anima</b> 写 tag 串且不吃权重语法。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">传输方式</span>
          </div>
          <select class="bbi-input bbi-select" v-model="settings.a1111.mode" @change="clearTest">
            <option value="server">酒馆服务端转发 /api/sd(手机推荐)</option>
            <option value="direct">页面直连 /sdapi/v1</option>
          </select>
          <p class="bbi-field-hint">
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
              选具体模型时每次请求都会带上 checkpoint 覆盖;留空则用服务端当前模型(Nightmare 建议先在 App 里选好)。
            </p>
            <p class="bbi-field-hint">
              ⚠ <b>留空更快</b>：填了具体模型，每个请求都会带一次换模型判定，与后端已加载的模型不一致时
              Nightmare 要重载（换模型、重建上下文），出图明显变慢。想用哪个模型先在 Nightmare 里选好，
              这里留空即可。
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
              没加 LoRA。加速档（如 dmd2 4step）必须在这里显式挂上——服务端的 checkpoint 里不含它。
            </p>
            <div v-for="(row, index) in loraRows" :key="index" class="field-row">
              <!--
                下拉而不是输入框:名字要和服务端 `models/_loras/` 里的文件名逐字一致,
                凭记忆敲一个字符的差别,Nightmare 就静默跳过(PromptLoras.resolve 返回
                null 即忽略,不报错)。能选的绝不让用户敲。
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
              ⚠ 只有<b>吃 LoRA 的底模</b>才生效（Nightmare 里是 SD 1.5/SDXL 的 Swap 转换版与各 DiT 家族）；
              普通 Anima QNN 包与未转换的 SDXL 会忽略它。名字拼错时服务端会静默跳过——用上面那行「实际下发」核对。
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
              候选来自插件内置的已知清单（读取时手机里 <code>Download/Nightmare/models/_loras/</code> 的 21 个文件）。
              酒馆的插件沙箱没有列目录的权限，所以新装的 LoRA 要在这里手动加一次。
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
              采样器与调度器是两格相乘的关系(8 × 3),Nightmare 没有 schedulers 接口,清单一向由这里补齐。
            </p>
          </div>

          <div v-if="!isMetheus" class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">速度预设</span>
            </div>
            <div class="field-row">
              <select class="bbi-input bbi-select" :value="''" @change="applySpeed(($event.target as HTMLSelectElement).value); ($event.target as HTMLSelectElement).value = ''">
                <option value="">套一个步数/CFG 组合…</option>
                <option v-for="p in speedPresets" :key="p.id" :value="p.id">
                  {{ p.label }}（{{ p.steps }} 步 / CFG {{ p.cfg }}）
                </option>
              </select>
            </div>
            <p class="bbi-field-hint">
              选了就写进下面的步数与 CFG，之后可再手改。加速能力在 Anima 2.9B 上是<b>默认开着</b>的
              （Nightmare 每次渲染自动挂 turbo LoRA）——60 多秒通常不是缺 LoRA，而是步数仍按 28 跑。
              切到「8 步」这一档，1024² 约 95 秒降到常规量级，而 28 步 CFG 4 要 7 分钟左右。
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
          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">常见画幅(一次填左右两栏)</span>
            </div>
            <div class="field-row">
              <select
                class="bbi-input bbi-select"
                :value="sizePreset"
                @change="applySize(($event.target as HTMLSelectElement).value)"
              >
                <option value="">选一套…</option>
                <option v-for="s in sizePresets" :key="s.id" :value="s.id">{{ s.label }}</option>
              </select>
            </div>
            <p class="bbi-field-hint">
              <template v-if="isMetheus">尺寸会传给 Metheus；最终像素尺寸可能按所选模型的要求调整。</template>
              <template v-else-if="isSdxlSize">SDXL 在 1024² 训练，非方图由引擎裁切，这里给桶值并让主体避开边缘。</template>
              <template v-else>Nightmare 会把任意值吸到模型最近的桶，这里直接给桶值，免得以为写了 900×1300 就真出 900×1300。</template>
            </p>
          </div>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">正向前缀(画风 / 基础词)</span>
          </div>
          <div class="field-row">
            <select
              class="bbi-input bbi-select"
              :value="promptPreset"
              @change="applyPreset(($event.target as HTMLSelectElement).value)"
            >
              <option value="">选一套基础词…</option>
              <option v-for="p in promptPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
          <input class="bbi-input" type="text" v-model="settings.a1111.qualityTags" placeholder="anime coloring, cel shading / 或 SDXL 的短句" spellcheck="false" />
          <p class="bbi-field-hint">
            <template v-if="isSdxl">SDXL 偏好连贯短句，套词本身就是示范；质量词（masterpiece/8k）收益极低。</template>
            <template v-else-if="isSdxlTag">动漫 SDXL 吃 tag 串，质量词要写（masterpiece 系 / Pony 的 score_9 系），别混。</template>
            <template v-else>拼在每一张图最前面。Anima 是纯 tag 串渠道，不要写 (tag:1.2) 这类权重——那是 NAI 的语法。</template>
          </p>
          <p v-if="presetNote" class="bbi-field-hint">{{ presetNote }}</p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">{{ isMetheus ? '负面提示（best-effort）' : '默认负面提示词' }}</span>
          </div>
          <input class="bbi-input" type="text" v-model="settings.a1111.negativePrompt" placeholder="lowres, bad anatomy" spellcheck="false" />
          <p v-if="isMetheus" class="bbi-field-hint">
            Metheus 没有独立负面 conditioning；柏宝绘会把它作为 <code>avoid: …</code> 文字合入正向提示词，效果由模型自行理解，不能等同 A1111 负面词。
          </p>
          <p v-else class="bbi-field-hint">与「选一套基础词」成对拉取,只覆盖本栏;会与每个画面的动态负面词合并。</p>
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
