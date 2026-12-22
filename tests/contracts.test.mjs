import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installHost } from './helpers/host.mjs';

const stored = {
  defaultBackend: 'webui',
  webui: {
    url: 'http://webui.example:8081',
    qualityTags: 'webui quality prefix',
    negativePrompt: 'webui avoid',
    portraitSize: '700×1000',
    landscapeSize: '1400×900',
    family: 'retired-family',
    presetId: 'retired-preset',
    sizeId: 'retired-size',
    speedPresets: [{ id: 'old-speed' }],
    promptPresets: [{ id: 'old-prompt' }],
    sizePresets: [{ id: 'old-size' }],
  },
  a1111: {
    url: 'http://a1111.example:7861',
    auth: 'user:token',
    qualityTags: 'A1111 quality prefix',
    portraitSize: '720×1024',
    landscapeSize: '1440×900',
    family: 'retired-family',
    presetId: 'retired-preset',
    sizeId: 'retired-size',
    speedPresets: [{ id: 'old-speed' }],
    promptPresets: [{ id: 'old-prompt' }],
    sizePresets: [{ id: 'old-size' }],
  },
  nai: {
    url: 'https://nai.example/api',
    key: 'nai-secret',
    family: 'retired-family',
    presetId: 'retired-preset',
    sizeId: 'retired-size',
    promptPresets: [{ id: 'old-prompt' }],
  },
  autoTag: {
    contextMessages: 0,
    prompts: {
      jailbreak: 'GENERIC JAILBREAK — keep this exact',
      naiV5Spec: 'CUSTOM NAI V5 SPEC — keep this exact',
      naiV5Thinking: 'CUSTOM NAI V5 THINKING — keep this exact',
      mossSpec: 'CUSTOM MOSS SPEC — keep this exact',
      mossThinking: 'CUSTOM MOSS THINKING — keep this exact',
      animaSpec: 'RETIRED ANIMA PROMPT',
      sdxlSpec: 'RETIRED SDXL PROMPT',
      familySpec: 'RETIRED FAMILY PROMPT',
      layoutPrompt: 'RETIRED LAYOUT PROMPT',
    },
  },
};

const host = installHost(stored);
const api = await import('./.dist/api.mjs');
const generation = await import('./.dist/generation.mjs');
await generation.hydrateSettings();
const { settings } = generation;

const clone = value => JSON.parse(JSON.stringify(value));
const profile = { naiCharPrompts: false, nl: false, lockedSize: null };
const sceneContext = () => {
  host.chat = [{
    name: 'Story', is_user: false, is_system: false,
    mes: '小雪推开窗，雨水落在桌边。她看见远处的灯光。',
  }];
  return host;
};
const optionsWith = promptUpdates => {
  const options = clone(settings.autoTag);
  options.contextMessages = 0;
  options.prompts = { ...options.prompts, ...promptUpdates };
  return options;
};
const messagesFor = (backend, options, environment, planning = 'select-scenes', selectedProfile = profile) =>
  generation.buildAutoTagMessages(
    sceneContext(), 0, options, null, undefined, null, undefined,
    selectedProfile, environment, planning,
  );
const allText = messages => messages.map(message => message.content).join('\n');

test('settings hydration drops retired preset data and keeps user values', () => {
  assert.equal(api.a1111Defaults().apiFlavor, 'a1111');
  assert.equal(api.a1111Defaults().url, 'http://127.0.0.1:8820');
  assert.equal(api.a1111Defaults().negativePrompt, 'lowres, bad anatomy, worst quality, low quality');
  assert.equal(api.a1111Defaults().metheusAppendNegative, false);

  assert.equal(settings.a1111.apiFlavor, 'a1111');
  assert.equal(settings.a1111.url, 'http://a1111.example:7861');
  assert.equal(settings.a1111.auth, 'user:token');
  assert.equal(settings.a1111.negativePrompt, 'lowres, bad anatomy, worst quality, low quality');
  assert.equal(settings.a1111.metheusAppendNegative, false, 'older saved settings migrate to opt-out');
  assert.equal(settings.webui.url, 'http://webui.example:8081');
  assert.equal(settings.webui.qualityTags, 'webui quality prefix');
  assert.equal(settings.webui.portraitSize, '700×1000');
  assert.equal(settings.webui.landscapeSize, '1400×900');
  assert.equal(settings.nai.url, 'https://nai.example/api');
  assert.equal(settings.nai.key, 'nai-secret');
  assert.equal(settings.autoTag.prompts.naiV5Spec, 'CUSTOM NAI V5 SPEC — keep this exact');
  assert.equal(settings.autoTag.prompts.naiV5Thinking, 'CUSTOM NAI V5 THINKING — keep this exact');
  assert.equal(settings.autoTag.prompts.mossSpec, 'CUSTOM MOSS SPEC — keep this exact');
  assert.equal(settings.autoTag.prompts.mossThinking, 'CUSTOM MOSS THINKING — keep this exact');
  assert.equal(settings.autoTag.promptSource, 'model', 'older saved settings retain the existing model-analysis route');
  assert.equal(api.normalizeAutoTagPromptSource('message'), 'message');
  assert.equal(api.normalizeAutoTagPromptSource('unknown'), 'model');

  for (const backend of [settings.webui, settings.a1111, settings.nai]) {
    for (const key of ['family', 'presetId', 'sizeId', 'speedPresets', 'promptPresets', 'sizePresets']) {
      assert.equal(Object.hasOwn(backend, key), false, `${key} should be discarded`);
    }
  }
  for (const key of ['animaSpec', 'sdxlSpec', 'familySpec', 'layoutPrompt']) {
    assert.equal(Object.hasOwn(settings.autoTag.prompts, key), false, `${key} should be discarded`);
  }
});

test('Metheus best-effort negative migration preserves explicit user choice', () => {
  const defaults = api.a1111Defaults();
  assert.equal(api.normalizeA1111({}, defaults).metheusAppendNegative, false);
  assert.equal(api.normalizeA1111({ metheusAppendNegative: true }, defaults).metheusAppendNegative, true);
});

test('Metheus payload contains only supported fields and preserves prompt bytes', () => {
  const conn = {
    ...api.a1111Defaults(),
    apiFlavor: 'metheus',
    qualityTags: '高质量',
    negativePrompt: 'bad anatomy',
    metheusAppendNegative: true,
    metheusLoraSpec: '绘画风格@0.8',
  };
  const caption = '雨夜中的小雪\n她说：“灯亮了。”\\n画面上的字';
  const payload = api.buildA1111Payload(conn, {
    prompt: caption,
    nl: 'blue window light',
    negative: 'duplicate person',
    seed: 42,
    size: 'landscape',
  });
  assert.deepEqual(Object.keys(payload).sort(), ['height', 'loras', 'prompt', 'seed', 'steps', 'width']);
  assert.deepEqual(payload, {
    prompt: '高质量, ' + caption + ', blue window light, avoid: bad anatomy, duplicate person',
    steps: 28,
    width: 1216,
    height: 832,
    seed: 42,
    loras: [{ name: '绘画风格', pct: 80 }],
  });
});

test('full A1111 payload remains its existing protocol shape', () => {
  const conn = {
    ...api.a1111Defaults(),
    qualityTags: 'score_9',
    negativePrompt: 'lowres',
    sampler: 'Euler A',
    scheduler: 'Normal',
  };
  assert.deepEqual(api.buildA1111Payload(conn, {
    prompt: '猫在窗边', nl: 'blue hour', negative: 'blurry', seed: 17, size: 'portrait',
  }), {
    prompt: 'score_9, 猫在窗边, blue hour',
    negative_prompt: 'lowres, blurry',
    steps: 28,
    cfg_scale: 6,
    width: 832,
    height: 1216,
    batch_size: 1,
    n_iter: 1,
    seed: 17,
    save_images: false,
    send_images: true,
    do_not_save_samples: true,
    do_not_save_grid: true,
    sampler_name: 'Euler A',
    scheduler: 'Normal',
  });
});

test('Metheus auto-tag uses captured custom options and generic jailbreak', async () => {
  const capturedProfile = { naiCharPrompts: false, nl: false, lockedSize: null };
  settings.defaultBackend = 'webui';
  settings.a1111.apiFlavor = 'metheus';
  const environment = generation.captureAutoTagEnvironment(capturedProfile);
  const options = optionsWith({
    jailbreak: 'GENERIC JAILBREAK — keep this exact',
    mossSpec: 'CUSTOM MOSS SPEC — exact unicode ✓\nsecond rule',
    mossThinking: 'CUSTOM MOSS THINKING — exact newline\ncheck this',
  });
  // Runner passes a point-in-time options/environment pair across async prompt assembly.
  settings.defaultBackend = 'nai';
  settings.a1111.apiFlavor = 'a1111';
  settings.autoTag.prompts.mossSpec = 'MUTATED AFTER CAPTURE';
  settings.autoTag.prompts.mossThinking = 'MUTATED THINKING AFTER CAPTURE';
  const capturedMessages = await messagesFor('webui', options, environment, 'select-scenes', capturedProfile);
  assert.equal(capturedMessages[0].content, 'GENERIC JAILBREAK — keep this exact');
  assert.ok(capturedMessages.some(message => message.content === options.prompts.mossSpec));
  assert.ok(capturedMessages.some(message => message.content === options.prompts.mossThinking));
  assert.ok(!allText(capturedMessages).includes('MUTATED AFTER CAPTURE'));
  assert.ok(!allText(capturedMessages).includes('MUTATED THINKING AFTER CAPTURE'));

  const defaults = optionsWith({ mossSpec: ' ', mossThinking: '' });
  const fallback = await messagesFor('webui', defaults, environment, 'select-scenes', capturedProfile);
  assert.ok(fallback.some(message => message.content === api.DEFAULT_MOSS_SPEC));
  assert.ok(fallback.some(message => message.content === api.DEFAULT_MOSS_THINKING));
});

test('MOSS markers are gated away from NAI, A1111, and Comfy prompts', async () => {
  const mossValues = {
    mossSpec: 'MOSS ONLY SPEC MARKER',
    mossThinking: 'MOSS ONLY THINKING MARKER',
    naiV5Spec: 'CUSTOM NAI V5 SPEC — keep this exact',
    naiV5Thinking: 'CUSTOM NAI V5 THINKING — keep this exact',
    comfySpec: 'CUSTOM COMFY SPEC MARKER',
    comfyThinking: 'CUSTOM COMFY THINKING MARKER',
  };
  const options = optionsWith(mossValues);

  const naiProfile = { naiCharPrompts: true, nl: false, lockedSize: null };
  settings.defaultBackend = 'nai';
  settings.nai.model = 'nai-diffusion-5-full';
  settings.nai.comicMode = false;
  const naiEnvironment = generation.captureAutoTagEnvironment(naiProfile);
  const naiMessages = await messagesFor('nai', options, naiEnvironment, 'select-scenes', naiProfile);
  assert.ok(naiMessages.some(message => message.content.startsWith('CUSTOM NAI V5 SPEC — keep this exact')));
  assert.ok(naiMessages.some(message => message.content === mossValues.naiV5Thinking));
  assert.ok(!allText(naiMessages).includes('MOSS ONLY SPEC MARKER'));
  assert.ok(!allText(naiMessages).includes('MOSS ONLY THINKING MARKER'));
  assert.ok(!allText(naiMessages).includes('MOSS-Image 提示词规范'));

  settings.defaultBackend = 'webui';
  settings.a1111.apiFlavor = 'a1111';
  const a1111Profile = { naiCharPrompts: false, nl: false, lockedSize: null };
  const a1111Environment = generation.captureAutoTagEnvironment(a1111Profile);
  const a1111Messages = await messagesFor('webui', options, a1111Environment, 'select-scenes', a1111Profile);
  assert.ok(!allText(a1111Messages).includes('MOSS ONLY SPEC MARKER'));
  assert.ok(!allText(a1111Messages).includes('MOSS ONLY THINKING MARKER'));
  assert.ok(!allText(a1111Messages).includes('MOSS-Image 提示词规范'));
  assert.ok(allText(a1111Messages).includes('danbooru 负面短 tag'));

  settings.defaultBackend = 'webui';
  settings.a1111.apiFlavor = 'metheus';
  const mossProfile = { naiCharPrompts: false, nl: false, lockedSize: null };
  const mossEnvironment = generation.captureAutoTagEnvironment(mossProfile);
  const mossMessages = await messagesFor('webui', options, mossEnvironment, 'select-scenes', mossProfile);
  assert.ok(allText(mossMessages).includes('best-effort 提示'));
  assert.ok(allText(mossMessages).includes('MOSS ONLY SPEC MARKER'));

  settings.defaultBackend = 'comfyui';
  const comfyEnvironment = generation.captureAutoTagEnvironment(a1111Profile);
  const comfyMessages = await messagesFor('comfyui', options, comfyEnvironment, 'select-scenes', a1111Profile);
  assert.ok(comfyMessages.some(message => message.content === 'CUSTOM COMFY SPEC MARKER'));
  assert.ok(comfyMessages.some(message => message.content === 'CUSTOM COMFY THINKING MARKER'));
  assert.ok(!allText(comfyMessages).includes('MOSS ONLY SPEC MARKER'));
  assert.ok(!allText(comfyMessages).includes('MOSS ONLY THINKING MARKER'));
  assert.ok(!allText(comfyMessages).includes('MOSS-Image 提示词规范'));
});

test('fixed-marker prompt uses its captured NAI profile and marker position', async () => {
  const markerProfile = { naiCharPrompts: true, nl: true, lockedSize: null };
  settings.defaultBackend = 'nai';
  settings.nai.model = 'nai-diffusion-5-full';
  settings.nai.comicMode = true;
  settings.nai.comicAnalysisMode = 'standard';
  const environment = generation.captureAutoTagEnvironment(markerProfile);
  const options = optionsWith({ mossSpec: 'MOSS SHOULD NOT LEAK INTO FIXED MARKERS' });
  settings.nai.comicMode = false;
  const messages = await messagesFor('nai', options, environment, 'fixed-markers', markerProfile);
  const text = allText(messages);
  assert.ok(text.includes('"position":"M1"'));
  assert.ok(text.includes('fixed-marker comic') || text.includes('配图标记'));
  assert.ok(!text.includes('MOSS SHOULD NOT LEAK INTO FIXED MARKERS'));
  assert.ok(!text.includes('MOSS-Image 提示词规范'));
});

test('generation snapshot freezes backend config independently of live settings', () => {
  settings.defaultBackend = 'webui';
  settings.a1111.apiFlavor = 'metheus';
  settings.a1111.url = 'http://snapshot.example:8081';
  settings.a1111.auth = 'snapshot:secret';
  const snapshot = generation.captureGenerationSnapshot();
  settings.defaultBackend = 'nai';
  settings.a1111.url = 'http://changed.example:9090';
  settings.a1111.auth = 'changed:secret';
  assert.equal(snapshot.backend, 'webui');
  assert.equal(snapshot.a1111.url, 'http://snapshot.example:8081');
  assert.equal(snapshot.a1111.auth, 'snapshot:secret');
  assert.equal(snapshot.status.backend, 'webui');
  assert.equal(snapshot.status.configured, true);
});

test('caption and tag parsers preserve only the documented special newlines', () => {
  const sourceText = '小雪推开窗，雨水落在桌边。';
  const caption = '可见文字第一行\n第二行；literal \\n 继续';
  const plan = generation.parseImagePlan(JSON.stringify({
    images: [{ position: 'P1', tag: caption, size: 'landscape', evidence: sourceText.slice(0, 8) }],
    changes: [
      { name: '小雪', field: 'new', fields: { sex: '1girl', hair: 'long black hair', eyes: 'blue eyes' }, position: 'P1', reason: 'first appearance' },
      { name: '不完整档案', field: 'new', fields: { sex: '1girl', hair: 'short hair' }, position: 'P1', reason: 'missing eyes' },
    ],
  }), [{ id: 'P1', sourceLine: 0, text: sourceText }], 1, 1);
  assert.equal(plan.images[0].tag, '可见文字第一行 第二行；literal \\n 继续');
  assert.equal(plan.images[0].size, 'landscape');
  assert.deepEqual(plan.changes.map(change => change.name), ['小雪']);
  assert.deepEqual(JSON.parse(plan.changes[0].value), {
    sex: '1girl', hair: 'long black hair', eyes: 'blue eyes',
  });

  const tag = {
    tag: '<image>\n@page 1\nText: “灯亮了。”',
    nl: 'The window glows.',
    negative: '',
    characters: [{ name: '小雪', tag: 'girl\nText: “回来啦。”', nl: '' }],
    size: 'portrait',
  };
  const parsed = generation.parseImageTagContent(generation.serializeImageTag(tag));
  assert.equal(parsed.tag, tag.tag);
  assert.equal(parsed.nl, tag.nl);
  assert.equal(parsed.characters[0].tag, tag.characters[0].tag);
  assert.equal(parsed.size, 'portrait');
});

test('MOSS archive validation requires complete appearance even on fandom profiles', () => {
  const sourceText = '小雪推开窗，雨水落在桌边。';
  const changes = [
    { name: '原创缺眼睛', field: 'new', fields: { sex: 'female', hair: 'black hair' }, position: 'P1' },
    { name: '同人缺外貌', field: 'new', fields: { sex: 'female', fandom: 'work character' }, position: 'P1' },
    { name: '小雪', field: 'new', fields: { sex: 'female', fandom: 'work character', hair: 'black hair', eyes: 'blue eyes' }, position: 'P1' },
  ];
  const base = JSON.stringify({
    images: [{ position: 'P1', tag: 'A girl opens a window in the rain.', evidence: sourceText.slice(0, 8) }],
    changes,
  });
  const segments = [{ id: 'P1', sourceLine: 0, text: sourceText }];

  const moss = generation.parseImagePlan(base, segments, 1, 1, undefined, true);
  assert.deepEqual(moss.changes.map(change => change.name), ['小雪']);
  // The existing tolerant parser policy is unchanged for NAI/A1111/Comfy.
  const otherBackends = generation.parseImagePlan(base, segments, 1, 1);
  assert.ok(otherBackends.changes.some(change => change.name === '同人缺外貌'));
});

test('compiled UI CSS contains the real control and overlay layers', () => {
  const css = readFileSync(new URL('./.dist/ui.css', import.meta.url), 'utf8');
  for (const selector of ['.bbi-root', '.bbi-modal-mask', '.bbi-lightbox', '.bbi-select-trigger', '.bbi-combo-box']) {
    assert.ok(css.includes(selector), `compiled CSS should include ${selector}`);
  }
});
