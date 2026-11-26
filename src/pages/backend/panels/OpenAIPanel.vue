<script setup lang="ts">
import {
  OPENAI_SIZE_PRESETS,
  fetchOpenAIModels,
  openaiBase,
  openaiPlainHttpProblem,
} from '@/backends/openai';
import Collapsible from '@/components/Collapsible.vue';
import { settings } from '@/state/settings';
import { computed, ref } from 'vue';

const conn = computed(() => settings.openai);

const loading = ref(false);
const message = ref('');
const ok = ref(false);
const models = ref<string[]>([]);
/** 模型很多(几百个)时用筛选框,和 A1111 面板同一套做法。 */
const modelFilter = ref('');
/** 手动填模型名：/models 拿不到、或服务端把图像模型的类型标得莫名其妙时，这条路必须留着。 */
const manualModel = ref('');
function useManualModel() {
  const m = manualModel.value.trim();
  if (!m) return;
  conn.value.model = m;
  if (!models.value.includes(m)) models.value = [m, ...models.value];
  message.value = `已用手填模型 ${m}`;
  ok.value = true;
}
const visibleModels = computed(() => {
  const q = modelFilter.value.trim().toLowerCase();
  if (!q) return models.value;
  return models.value.filter(m => m.toLowerCase().includes(q));
});

/** 用户改了地址或 key:旧清单与旧结论一律作废,避免拿上一个站点的模型去出图。 */
function clearResult() {
  message.value = '';
  ok.value = false;
}

const plainHttp = computed(() => openaiPlainHttpProblem(conn.value));
const baseShown = computed(() => openaiBase(conn.value));

async function loadModels() {
  loading.value = true;
  message.value = '';
  ok.value = false;
  try {
    const list = await fetchOpenAIModels(conn.value);
    models.value = list;
    ok.value = true;
    message.value = `拉到 ${list.length} 个图像模型`;
    // 当前选择不在新清单里就退到第一个,免得继续用上一个站点的模型名
    if (conn.value.model && !list.includes(conn.value.model)) {
      conn.value.model = list[0] ?? '';
      message.value += `;原选择不在此清单,已切到 ${conn.value.model || '空'}`;
    } else if (!conn.value.model && list.length) {
      conn.value.model = list[0];
    }
  } catch (error) {
    models.value = [];
    message.value = (error as Error).message;
  } finally {
    loading.value = false;
  }
}

/** 模型名里如果看着像文本模型,提示一句——名字过滤不保证能真出图。 */
const looksTexty = computed(() => {
  const m = conn.value.model.toLowerCase();
  if (!m) return false;
  return !/image|dall|flux|sd|seedream|wanx|cogview|kolors|imagen|banana|paint|draw/.test(m);
});
</script>

<template>
  <div class="panel">
    <p class="bbi-page-intro">
      OpenAI 兼容接口(<code>/v1/images/generations</code>)。填地址与 Key 后可自动拉取模型清单。
      适合各家官方端点与中转站;只有对话接口的网关会自动降级到 <code>/chat/completions</code>。
    </p>

    <div class="bbi-sections">
      <Collapsible title="配置" :open="true">
        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">API 地址</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="conn.baseURL"
            placeholder="https://api.openai.com/v1"
            spellcheck="false"
            @input="clearResult"
          />
          <p class="bbi-field-hint">
            要带版本段,通常是结尾的 <code>/v1</code>。填了主机名没带协议会自动补 <code>https://</code>。
            <template v-if="baseShown">当前实际请求:<code>{{ baseShown }}/models</code></template>
          </p>
          <p v-if="plainHttp" class="bbi-field-warn">{{ plainHttp }}</p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">API Key</span>
          </div>
          <input
            class="bbi-input"
            type="password"
            v-model="conn.apiKey"
            placeholder="sk-…"
            spellcheck="false"
            autocomplete="off"
            @input="clearResult"
          />
          <p class="bbi-field-hint">只存在本机设置里,不会被写进插件产物或日志。</p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">模型</span>
            <div class="field-row">
              <button type="button" class="bbi-btn" :disabled="loading" @click="loadModels()">
                {{ loading ? '拉取中…' : '拉取模型' }}
              </button>
            </div>
          </div>
          <div class="field-row">
            <select class="bbi-input bbi-select" v-model="conn.model">
              <option value="">{{ models.length ? '选一个模型…' : '先点「拉取模型」' }}</option>
              <option v-for="m in visibleModels" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>
          <input
            v-if="models.length > 12"
            class="bbi-input"
            type="text"
            v-model="modelFilter"
            placeholder="筛选模型名…"
            spellcheck="false"
          />
          <p v-if="message" class="bbi-field-hint" :class="{ 'is-bad': !ok }">{{ message }}</p>
          <p class="bbi-field-hint">
            清单来自 <code>GET /models</code>,按名字里是否含 image / flux / dall-e / seedream 等关键字筛。
            中转站命名不规范时会漏筛,打开下面开关可看全部。
          </p>
          <label class="bbi-check">
            <input type="checkbox" v-model="conn.showAllModels" @change="clearResult" />
            <span>显示全部模型(不过滤)</span>
          </label>

          <div class="field-row">
            <input
              class="bbi-input"
              type="text"
              v-model="manualModel"
              placeholder="或直接手填模型名,如 qwen-image-2.1-turbo"
              spellcheck="false"
              @keyup.enter="useManualModel()"
            />
            <button type="button" class="bbi-btn" @click="useManualModel()">用这个</button>
          </div>
          <p class="bbi-field-hint">
            拉不到清单时走这条。服务端可能不给图像模型打 image 类型——有的把它标成 <code>picture</code>,
            有的名字里根本没有图像关键字。
          </p>
          <p v-if="looksTexty" class="bbi-field-hint">
            当前模型名不像图像模型。名字过滤不保证能真出图——如果报错,换一个带 image 的试试。
          </p>
        </div>
      </Collapsible>

      <Collapsible title="出图参数" :open="true">
        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">尺寸</span>
          </div>
          <select class="bbi-input bbi-select" v-model="conn.sizeId">
            <option v-for="s in OPENAI_SIZE_PRESETS" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
          <p class="bbi-field-hint">
            各家支持的尺寸不一样。<code>size</code> 被拒时会自动去掉该字段重试一次,用供应商默认尺寸。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">质量词前缀</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="conn.qualityTags"
            placeholder="可留空"
            spellcheck="false"
          />
          <p class="bbi-field-hint">拼在每一张图提示词最前面。留空就不加。</p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">偏好描述</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="conn.negativePrompt"
            placeholder="可留空"
            spellcheck="false"
          />
          <p class="bbi-field-hint">
            这个协议没有负面提示词字段,所以不写进请求体;会以 <code>avoid: …</code> 追加在正向词末尾。
          </p>
        </div>
      </Collapsible>

      <Collapsible title="这把接口怎么用" :open="false">
        <p class="bbi-field-hint">
          出图按顺序尝试三条路径,前一条失败才走后面:
        </p>
        <ol class="bbi-field-hint">
          <li><code>POST /images/generations</code>,带 <code>response_format: b64_json</code> —— OpenAI 官方</li>
          <li>同上,但返回里只有 <code>url</code> 时,当场把图下载成 data URL —— 多数中转站</li>
          <li><code>POST /chat/completions</code>,带 <code>modalities: [image, text]</code> —— 只有对话接口的网关</li>
        </ol>
        <p class="bbi-field-hint">
          <code>response_format</code> 与 <code>size</code> 被拒(400/415/422)时各去掉重试一次;
          401/403/429 一律直接报错,因为重发多少次结果都一样。
        </p>
      </Collapsible>
    </div>
  </div>
</template>
