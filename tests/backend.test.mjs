// Ported offline contracts; imports are always rebuilt from this checkout.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';
import * as api from './.dist/api.mjs';
import { installHost } from './helpers/host.mjs';
installHost();
const realFetch = globalThis.fetch;
const origin = { base: 'http://127.0.0.1:1' };
globalThis.fetch = (input, init) => {
  const raw = input instanceof Request ? input.url : input;
  const url = typeof raw === 'string' && raw.startsWith('/') ? origin.base + raw : raw;
  if (new URL(url).origin !== origin.base) throw new Error('Offline test blocked non-fixture fetch');
  return realFetch(url, init);
};
// Register assertions after all top-level fixture requests have completed. Otherwise
// node:test can finish the early cases and run the server-closing after hook mid-setup.
const checks = [];
const ok = (name, condition, detail = '') => checks.push([name, () => assert.ok(condition, detail)]);
const rejects = async (name, fn, pattern) => {
  const error = await fn().then(() => null, error => error);
  checks.push([name, () => { assert.ok(error, 'Expected rejection'); assert.match(error.message, pattern); }]);
};
// Busy behavior is exercised without spending real-world polling intervals.
api.a1111BusyPolicy.pollMs = 5;
/* ------------------------------- 测试图片 ------------------------------- */
function chunk(tag, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(tag), data])) >>> 0);
  return Buffer.concat([len, Buffer.from(tag), data, crc]);
}
function png(w = 16, h = 16) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (w * 3 + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 3] = (x * 40) % 256;
      raw[off + 2 + x * 3] = (y * 40) % 256;
      raw[off + 3 + x * 3] = 128;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const GOOD = png().toString('base64');

/* ------------------------------- 本地替身 ------------------------------- */
const state = { lastServer: null, lastDirect: null, lastAuth: null, busyHits: 0, inFlight: 0, maxInFlight: 0 };
const server = createServer((req, res) => {
  const url = req.url.split('?')[0];
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); };
    const empty = code => { res.writeHead(code); res.end(); };
    let parsed = {};
    try { parsed = body ? JSON.parse(body) : {}; } catch { /* 忽略 */ }

    // ---- 宿主(TauriTavern 风格)路由 ----
    if (url === '/api/sd/ping') { state.lastServer = parsed; return empty(200); }
    if (url === '/api/sd/models') {
      state.lastServer = parsed;
      if (parsed.auth !== 'tavern:secret') return send(401, { error: 'a token is needed' });
      return send(200, [{ value: 'anima_2_9b', text: 'anima_2_9b' }, { value: 'krea_2', text: 'krea_2' }]);
    }
    if (url === '/api/sd/samplers') return send(501, { error: 'not implemented' });
    if (url === '/api/sd/generate') {
      state.lastServer = parsed;
      if (parsed.auth !== 'tavern:secret') return send(500, { error: 'upstream 401 · a token is needed' });
      // 渲染锁替身:一次只跑一个,第二个回 already rendering(与 Nightmare 同字面)
      if (parsed.prompt.includes('__busy_always__')) return send(500, { error: 'already rendering (api)' });
      if (parsed.prompt.includes('__busy_once__') && state.busyHits++ === 0) return send(500, { error: 'already rendering (api)' });
      if (parsed.prompt.includes('__trunc__')) return send(200, { images: [GOOD.slice(0, Math.floor(GOOD.length / 2 / 4) * 4)], info: '{}' });
      if (parsed.prompt.includes('__unauth__')) return send(500, { error: 'upstream 401 · a token is needed. Settings → API' });
      if (parsed.prompt.includes('__rgb__')) return send(200, { images: ['AQIDBAUG'], info: '{}' });
      if (parsed.prompt.includes('__busy__')) return send(500, { error: 'the app is rendering' });
      const answer = () => send(200, { images: [GOOD], info: JSON.stringify({ seed: 4242, sd_model_name: 'anima_2_9b' }) });
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      setTimeout(() => { state.inFlight--; answer(); }, parsed.prompt.includes('__slow__') ? 80 : 0);
      return undefined;
    }

    // ---- A1111 直连路由 ----
    if (url === '/sdapi/v1/options' && req.method === 'GET') {
      state.lastAuth = req.headers.authorization || '';
      return send(200, { sd_model_checkpoint: 'anima_2_9b' });
    }
    if (url === '/sdapi/v1/sd-models') {
      state.lastAuth = req.headers.authorization || '';
      return send(200, [{ title: 'anima_2_9b', model_name: 'anima_2_9b' }]);
    }
    if (url === '/sdapi/v1/samplers') return send(200, [{ name: 'DPM++ 2M SDE' }, { name: 'Euler A' }]);
    if (url === '/sdapi/v1/txt2img') {
      state.lastDirect = parsed;
      state.lastAuth = req.headers.authorization || '';
      return send(200, { images: [GOOD], info: { seed: 99 } });
    }
    return send(404, { error: 'no such endpoint: ' + url });
  });
});

const port = await new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const base = `http://127.0.0.1:${port}`;
origin.base = base;
const conn = over => ({ ...api.a1111Defaults(), url: base, auth: 'tavern:secret', negativePrompt: 'lowres', ...over });
after(async () => { globalThis.fetch = realFetch; await new Promise(resolve => server.close(resolve)); });

/* --------------------------------- 用例 --------------------------------- */
{
  const result = await api.testA1111Connection(conn());
  ok('server 模式测试连接返回 server', result.mode === 'server', result.mode);
  ok('server 模式读到 {value,text} 模型清单', result.models.includes('anima_2_9b') && result.models.length === 2, JSON.stringify(result.models));
}

{
  const bad = await api.testA1111Connection(conn({ auth: 'tavern:wrong' })).then(() => null, e => e);
  ok('令牌错误会失败且提示令牌', !!bad && /令牌|401/.test(bad.message), bad?.message?.slice(0, 120));
}

{
  const out = await api.generateA1111Image(conn(), { prompt: 'a lighthouse', nl: 'golden hour', negative: 'blurry', seed: 7, size: 'portrait' });
  ok('server 出图返回 data URL', out.result.url.startsWith('data:image/png;base64,'), out.result.url.slice(0, 30));
  ok('server 出图回传服务端种子', out.seed === 4242, String(out.seed));
  const body = state.lastServer;
  ok('转发体带 url 与 auth', body.url === base && body.auth === 'tavern:secret');
  ok('竖屏尺寸按 conn 解析', body.width === 832 && body.height === 1216, `${body.width}x${body.height}`);
  ok('质量词与自然语言拼进正向', body.prompt.startsWith('a lighthouse, golden hour'), body.prompt);
  ok('默认负面词与动态负面合并', body.negative_prompt.includes('lowres') && body.negative_prompt.includes('blurry'), body.negative_prompt);
  ok('步数与 CFG 按设置下发', body.steps === 28 && body.cfg_scale === 6, `${body.steps}/${body.cfg_scale}`);
  ok('采样器与调度器下发', body.sampler_name === 'DPM++ 2M SDE' && body.scheduler === 'Karras', `${body.sampler_name}/${body.scheduler}`);
  ok('未选模型时不带 override', !('override_settings' in body));
  ok('关掉自动保存样本', body.do_not_save_samples === true && body.send_images === true);
}

{
  await api.generateA1111Image(conn({ model: 'krea_2', cfg: 0 }), { prompt: 'p', seed: 1, size: 'landscape' });
  const body = state.lastServer;
  ok('选模型时带 checkpoint 覆盖', body.override_settings?.sd_model_checkpoint === 'krea_2', JSON.stringify(body.override_settings));
  ok('CFG=0 不被默认值吃掉', body.cfg_scale === 0, String(body.cfg_scale));
  ok('横屏尺寸生效', body.width === 1216 && body.height === 832, `${body.width}x${body.height}`);
}

{
  await api.generateA1111Image(conn({ sampler: '', scheduler: '', model: '' }), { prompt: 'p', seed: 2, size: 'portrait' });
  const body = state.lastServer;
  ok('采样器留空则不下发', !('sampler_name' in body) && !('scheduler' in body), JSON.stringify(Object.keys(body)));
}

await rejects('截断的图片被拒绝', () => api.generateA1111Image(conn(), { prompt: '__trunc__', seed: 3, size: 'portrait' }), /截断|不完整|过短/);
await rejects('裸 RGB 被拒绝', () => api.generateA1111Image(conn(), { prompt: '__rgb__', seed: 3, size: 'portrait' }), /PNG|base64|过短/);
await rejects('上游 401 透出人话', () => api.generateA1111Image(conn(), { prompt: '__unauth__', seed: 3, size: 'portrait' }), /HTTP 500.*令牌/);

{
  const models = await api.fetchA1111Models(conn());
  ok('fetchA1111Models 去重取值', models.length === 2 && models[0] === 'anima_2_9b', JSON.stringify(models));
  const samplers = await api.fetchA1111Samplers(conn());
  ok('samplers 不可用时回落建议清单', samplers.includes('DPM++ 2M SDE'), JSON.stringify(samplers.slice(0, 3)));
}

{
  // 直连模式:宿主路由不通(用一个只实现 /sdapi 的地址判断),明确按 direct 走
  const direct = await api.testA1111Connection(conn({ mode: 'direct' }));
  ok('direct 模式连通', direct.mode === 'direct' && direct.currentModel === 'anima_2_9b', `${direct.mode}/${direct.currentModel}`);
  ok('direct 用 Basic 认证头', state.lastAuth.startsWith('Basic '), state.lastAuth.slice(0, 12));
  const out = await api.generateA1111Image(conn({ mode: 'direct' }), { prompt: 'direct', seed: 5, size: 'portrait' });
  ok('direct 出图成功', out.result.url.startsWith('data:image/png;base64,'), out.result.url.slice(0, 20));
  ok('direct 回传种子', out.seed === 99, String(out.seed));
  ok('direct 请求体不带 url/auth(留在头上)', !('url' in state.lastDirect) && !('auth' in state.lastDirect));
}

{
  const payload = api.buildA1111Payload(conn({ steps: 9999, cfg: -5 }), { prompt: 'p', seed: -1, size: 'portrait' });
  ok('步数被夹到 1..150', payload.steps === 150, String(payload.steps));
  ok('非法 CFG 回落默认', payload.cfg_scale === 6, String(payload.cfg_scale));
  ok('负种子按 -1 交给服务端', payload.seed === -1, String(payload.seed));
}

{
  const norm = api.normalizeA1111({ url: '  http://127.0.0.1:8820/  ', auth: ' tavern:t ', steps: '32', cfg: '0', mode: 'nope' }, api.a1111Defaults());
  ok('归一化去空白并保留 CFG 0', norm.url === 'http://127.0.0.1:8820/' && norm.cfg === 0 && norm.steps === 32, JSON.stringify(norm).slice(0, 120));
  ok('非法模式回落 server', norm.mode === 'server', norm.mode);
  const empty = api.normalizeA1111({}, api.a1111Defaults());
  ok('空对象取默认', empty.url === 'http://127.0.0.1:8820' && empty.steps === 28, empty.url);
}

{
  const dims = api.assertPngBase64(GOOD, '测试');
  ok('合法 PNG 通过校验并读出尺寸', dims.width === 16 && dims.height === 16, JSON.stringify(dims));
  await rejects('随机 base64 被拒绝', async () => api.assertPngBase64(Buffer.alloc(400, 7).toString('base64'), '测试'), /PNG|不完整|过短/);
}

{
  const size = api.a1111Size(conn({ portraitSize: 'garbage', landscapeSize: '1280×720' }), 'landscape');
  ok('尺寸解析失败时回落默认', size.width === 1280 && size.height === 720, JSON.stringify(size));
}

/* --------------------- 渲染锁(Nightmare already rendering) --------------------- */
{
  const waits = [];
  const out = await api.generateA1111Image(
    conn(),
    { prompt: '__busy_once__', seed: 11, size: 'portrait' },
    undefined,
    info => waits.push(info),
  );
  ok('撞锁一次后重试成功', out.result.url.startsWith('data:image/png;base64,'), out.result.url.slice(0, 24));
  ok('重试期间回调等待信息', waits.length >= 1 && waits[0].holder === 'api', JSON.stringify(waits[0] ?? null));
}

{
  const saved = { ...api.a1111BusyPolicy };
  api.a1111BusyPolicy.waitMs = 60;
  api.a1111BusyPolicy.pollMs = 10;
  const err = await api
    .generateA1111Image(conn(), { prompt: '__busy_always__', seed: 12, size: 'portrait' })
    .then(() => null, e => e);
  api.a1111BusyPolicy.waitMs = saved.waitMs;
  api.a1111BusyPolicy.pollMs = saved.pollMs;
  ok('一直占锁时抛 A1111BusyError 并说明持有者', err?.name === 'A1111BusyError' && err.holder === 'api', `${err?.name}/${err?.holder}`);
  ok('超时文案带等待秒数', /等了 \d+ 秒/.test(err?.message ?? ''), err?.message?.slice(0, 80));
}

{
  state.maxInFlight = 0;
  const [a, b] = await Promise.all([
    api.generateA1111Image(conn(), { prompt: 'first __slow__', seed: 21, size: 'portrait' }),
    api.generateA1111Image(conn(), { prompt: 'second __slow__', seed: 22, size: 'portrait' }),
  ]);
  ok('两次调用被串行化(不并发打服务端)', state.maxInFlight === 1, String(state.maxInFlight));
  ok('串行后两张都拿到图', a.result.url.startsWith('data:image/png') && b.result.url.startsWith('data:image/png'));
}

/* ------------------------------ 采样器清单 ------------------------------ */
{
  const merged = api.mergeA1111Samplers(['DPM++ 2M SDE', 'UniPC', 'Euler A']);
  ok('清单并入服务端多出来的采样器', merged.includes('UniPC'), JSON.stringify(merged));
  ok('清单不重复', new Set(merged).size === merged.length, JSON.stringify(merged));
  ok('内置 8 支基底都在', api.A1111_SAMPLER_HINTS.every(n => merged.includes(n)), JSON.stringify(api.A1111_SAMPLER_HINTS));
  const combos = api.A1111_SAMPLER_COMBOS;
  ok('采样器×调度器组合共 22 项(7×3 + LCM)', combos.length === 22, String(combos.length));
  ok('LCM 不带调度后缀', combos.includes('LCM') && !combos.some(c => c.startsWith('LCM ')), combos.filter(c => c.startsWith('LCM')).join(','));
  ok('组合名形如 DPM++ 2M SDE Karras', combos.includes('DPM++ 2M SDE Karras'), combos.slice(0, 3).join('|'));

  const viaDirect = await api.fetchA1111Samplers(conn({ mode: 'direct' }));
  ok('直连拿到服务端清单并补齐', viaDirect.includes('Euler A') && viaDirect.includes('LCM'), JSON.stringify(viaDirect));
  const viaServer = await api.fetchA1111Samplers(conn());
  ok('服务端路由 501 时也用完整清单', viaServer.length === 8, String(viaServer.length));
}

{
  const lcm = api.buildA1111Payload(conn({ sampler: 'LCM', scheduler: 'Karras' }), { prompt: 'p', seed: 1, size: 'portrait' });
  ok('LCM 强制 Automatic 调度', lcm.scheduler === 'Automatic', String(lcm.scheduler));
  const dpm = api.buildA1111Payload(conn({ sampler: 'DPM++ 2M SDE', scheduler: 'Exponential' }), { prompt: 'p', seed: 1, size: 'portrait' });
  ok('普通采样器原样下发调度器', dpm.scheduler === 'Exponential', String(dpm.scheduler));
  const auto = api.normalizeA1111({ scheduler: 'Automatic' }, api.a1111Defaults());
  ok('老值 Automatic 归一成 Normal', auto.scheduler === 'Normal', auto.scheduler);
}

/* LoRA syntax and prompt transport, independent of retired model presets. */
  ok('lora 空清单不产生标签', api.formatA1111Loras('') === '' && api.formatA1111Loras(undefined) === '');
  ok('lora 单条带权重', api.formatA1111Loras('dmd2_sdxl_4step_lora.safetensors@0.8')
    === '<lora:dmd2_sdxl_4step_lora.safetensors:0.8>', api.formatA1111Loras('dmd2_sdxl_4step_lora.safetensors@0.8'));
  ok('lora 缺权重默认 1', api.formatA1111Loras('foo.safetensors') === '<lora:foo.safetensors:1>');
  ok('lora 多条按行解析', api.parseA1111Loras('a.safetensors@1\nb.safetensors@0.5').length === 2);
  ok('lora 分号也能分隔', api.parseA1111Loras('a.safetensors@1;b.safetensors@0.5').length === 2);
  ok('lora 权重夹到 0~2', api.parseA1111Loras('a@9')[0].weight === 2 && api.parseA1111Loras('a@-5')[0].weight === 0);
  ok('lora 权重非法回落 1', api.parseA1111Loras('a@abc')[0].weight === 1);
  ok('lora 全角@与全角冒号也认', api.parseA1111Loras('a＠0.5')[0].weight === 0.5
    && api.parseA1111Loras('a：0.5')[0].weight === 0.5);
  ok('lora 注释行与空行跳过', api.parseA1111Loras('# 注释\n\n// 也是\na@1').length === 1);
  ok('lora 名字两侧引号剥掉', api.parseA1111Loras('"a.safetensors"@1')[0].name === 'a.safetensors');
  ok('lora 只有名字没权重', api.parseA1111Loras('dmd2_sdxl_4step_lora.safetensors')[0].name === 'dmd2_sdxl_4step_lora.safetensors');
  ok('lora 权重按两位小数渲染', api.formatA1111Loras('a@0.666666') === '<lora:a:0.67>', api.formatA1111Loras('a@0.666666'));

  const loraConn = { ...api.a1111Defaults(), loraSpec: 'dmd2_sdxl_4step_lora.safetensors@0.8' };
  const loraPrompt = api.composeA1111Prompt(loraConn, { prompt: '1girl, solo', seed: 1, size: 'portrait' });
  ok('lora 标签进正向提示词', loraPrompt.includes('<lora:dmd2_sdxl_4step_lora.safetensors:0.8>'), loraPrompt);
  ok('lora 标签排在画面词之前', loraPrompt.indexOf('<lora:') < loraPrompt.indexOf('1girl'), loraPrompt);
  const plainPrompt = api.composeA1111Prompt(api.a1111Defaults(), { prompt: '1girl, solo', seed: 1, size: 'portrait' });
  ok('没配 lora 时提示词里没有标签', !plainPrompt.includes('<lora:'), plainPrompt);
  ok('候选含用户补充的名字', api.loraCandidates({
    loraNames: ['a.safetensors'], loraExtraNames: ['b.safetensors'], loraSpec: '',
  }).join(',') === 'a.safetensors,b.safetensors');
  ok('候选含已选中但不在清单里的名字', api.loraCandidates({
    loraNames: [], loraExtraNames: [], loraSpec: 'zzz.safetensors@0.7',
  }).join(',') === 'zzz.safetensors');
  ok('候选去重', api.loraCandidates({
    loraNames: ['a.safetensors'], loraExtraNames: ['a.safetensors'], loraSpec: 'a.safetensors@1',
  }).length === 1);
  ok('候选按名字排序', api.loraCandidates({
    loraNames: ['b.safetensors', 'a.safetensors'], loraExtraNames: [], loraSpec: '',
  }).join(',') === 'a.safetensors,b.safetensors');

for (const [name, run] of checks) test(name, run);
