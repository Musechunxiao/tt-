import test from 'node:test';
import assert from 'node:assert/strict';
import { installHost } from './helpers/host.mjs';

const host = installHost();
const api = await import('./.dist/api.mjs');
const generation = await import('./.dist/generation.mjs');
await generation.hydrateSettings();
const { settings } = generation;

const noCharacters = { naiCharPrompts: false, nl: false, lockedSize: null };
const naiWithCharacters = { naiCharPrompts: true, nl: true, lockedSize: null };
const library = '- 小林: sex=男性; hair=短黑发; eyes=棕色眼睛';

async function promptFor({ backend, apiFlavor = 'a1111', profile = noCharacters, planning = 'select-scenes', comic = false, promptOverrides = {} }) {
  host.chat = [{
    name: 'Story', is_user: false, is_system: false,
    mes: '小林把蓝色陶杯放在窗台。玻璃上写着“HELLO”。雨点敲着窗户。',
  }];
  settings.defaultBackend = backend;
  settings.a1111.apiFlavor = apiFlavor;
  settings.nai.model = 'nai-diffusion-5-full';
  settings.nai.comicMode = comic;
  settings.nai.comicAnalysisMode = 'standard';

  const options = JSON.parse(JSON.stringify(settings.autoTag));
  options.contextMessages = 0;
  options.prompts = { ...options.prompts, ...promptOverrides };
  const environment = generation.captureAutoTagEnvironment(profile);
  const messages = await generation.buildAutoTagMessages(
    host, 0, options, null, undefined, library, undefined, profile, environment, planning,
  );
  return messages.map(message => message.content).join('\n');
}

const requiredLanguageClauses = [
  'Write every model-generated visual description in natural, faithful English.',
  'images[].tag',
  'images[].nl',
  'images[].negative',
  'characters[].tag',
  'characters[].nl',
  'human-readable fixed-appearance values in changes[].fields',
  'character names and other proper names exactly as supplied',
  'position identifiers and evidence verbatim',
  'JSON keys',
  'LoRA, model, workflow, and sampler technical identifiers',
  'visible text',
  'original language',
  'inside quotes',
];

for (const scenario of [
  { name: 'MOSS', backend: 'webui', apiFlavor: 'metheus' },
  { name: 'NAI', backend: 'nai', profile: naiWithCharacters },
  { name: 'A1111', backend: 'webui', apiFlavor: 'a1111' },
  { name: 'ComfyUI', backend: 'comfyui', profile: { ...noCharacters, nl: true } },
  {
    name: 'fixed markers', backend: 'nai', profile: naiWithCharacters,
    planning: 'fixed-markers', comic: true,
  },
]) {
  test(`${scenario.name} automatic prompt requires faithful English output`, async () => {
    const prompt = await promptFor(scenario);
    for (const clause of requiredLanguageClauses) {
      assert.ok(prompt.includes(clause), `missing English-output clause: ${clause}`);
    }
    assert.match(prompt, /Translate descriptions from the source language without changing, adding, or omitting facts\./);
  });
}

for (const scenario of [
  { name: 'MOSS natural-language', backend: 'webui', apiFlavor: 'metheus' },
  { name: 'NAI character prompts', backend: 'nai', profile: naiWithCharacters },
  { name: 'comic pages', backend: 'nai', profile: naiWithCharacters, comic: true },
  { name: 'fixed markers', backend: 'nai', planning: 'fixed-markers', comic: true },
]) {
  test(`${scenario.name} sample uses source placeholders and includes evidence`, async () => {
    const prompt = await promptFor(scenario);
    assert.match(prompt, /"evidence"\s*:\s*"<a short, continuous, verbatim quote from this image’s source segment>"/);
    assert.match(prompt, scenario.planning === 'fixed-markers'
      ? /"position"\s*:\s*"<assigned M marker>"/
      : /"position"\s*:\s*"<source P number>"/);
  });
}

test('MOSS caption sample is a natural English sentence template', async () => {
  const prompt = await promptFor({ backend: 'webui', apiFlavor: 'metheus' });
  assert.match(prompt, /In <a setting from the source>, <the source-grounded subject and action> are shown with/);
  assert.match(prompt, /<lighting and palette>, rendered in <one visual style>/);
});

test('default MOSS spec requires English captions and tags', () => {
  assert.match(api.DEFAULT_MOSS_SPEC, /Every caption and tag string must be written in English\./);
  assert.match(api.DEFAULT_MOSS_SPEC, /visible text.*verbatim in its original language/i);
});

test('default fixed-appearance rules preserve facts while translating descriptions', async () => {
  const comfy = await promptFor({ backend: 'comfyui' });
  const nai = await promptFor({ backend: 'nai', profile: naiWithCharacters });
  assert.match(comfy, /字段描述忠实翻译为英文/);
  assert.doesNotMatch(comfy, /用词一字不改/);
  assert.match(nai, /faithfully translate descriptive Tag fields into English/);
});

test('non-NAI fixed appearance guidance does not conflict with English output', async () => {
  const prompt = await promptFor({ backend: 'comfyui' });
  assert.match(prompt, /忠实翻译为英文/);
  assert.doesNotMatch(prompt, /直接照抄库中该角色的字段值写进 tag\/nl/);
});

test('user-authored backend prompt text remains byte-for-byte present', async () => {
  const custom = 'CUSTOM MOSS SPEC — 保留这段原文，不要翻译';
  const prompt = await promptFor({
    backend: 'webui', apiFlavor: 'metheus',
    promptOverrides: { mossSpec: custom },
  });
  assert.ok(prompt.includes(custom));
});
