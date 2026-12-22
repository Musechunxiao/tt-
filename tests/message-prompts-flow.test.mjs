import test from 'node:test';
import assert from 'node:assert/strict';
import { installHost } from './helpers/host.mjs';

const host = installHost();
host.getCurrentChatId = () => 'direct-fixture';
globalThis.toastr = { warning() {}, info() {}, error() {}, success() {} };
const generation = await import('./.dist/generation.mjs');
await generation.hydrateSettings();
globalThis.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
};
test('message mode does not request an analysis API or change untagged prose', async () => {
  const source = 'A red bicycle stands by the window.';
  host.chat = [{ name: 'Story', is_user: false, is_system: false, mes: source }];
  const settings = generation.settings;
  settings.enabled = true;
  settings.autoTag.enabled = true;
  settings.autoTag.promptSource = 'message';
  settings.autoTag.autoGenerate = true;
  settings.autoTag.streamGen = true;
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('unexpected network'); };
  try {
    await generation.handleMessageImagePrompts(0, false, () => { throw new Error('unexpected queue dispatch'); });
    assert.deepEqual(calls, []);
    assert.equal(host.chat[0].mes, source);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('existing message prompts are handed to the image queue without analysis requests', async () => {
  const rawTag = '<bbi_image>A red bicycle by a rain-streaked window.<size>landscape</size></bbi_image>';
  host.chat = [{ name: 'Story', is_user: false, is_system: false, mes: `A bicycle waits outside.\n${rawTag}` }];
  const settings = generation.settings;
  settings.enabled = true;
  settings.autoTag.enabled = true;
  settings.autoTag.promptSource = 'message';
  settings.autoTag.autoGenerate = true;
  const dispatched = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { throw new Error(`unexpected analysis fetch: ${args[0]}`); };
  try {
    await generation.handleMessageImagePrompts(0, false, (...args) => dispatched.push(args));
    assert.deepEqual(dispatched, [['direct-fixture', 0, 0]]);
    assert.equal(host.chat[0].mes, `A bicycle waits outside.\n${rawTag}`);
    assert.equal(generation.consumeAutoGenerate('direct-fixture', 0, 0, 0), 'auto');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('autoGenerate off keeps cards manual; an explicit floor action dispatches existing prompts', async () => {
  const rawTag = '<bbi_image>Rain on a street sign.</bbi_image>';
  host.chat = [{ name: 'Story', is_user: false, is_system: false, mes: rawTag }];
  const settings = generation.settings;
  settings.enabled = true;
  settings.autoTag.enabled = true;
  settings.autoTag.promptSource = 'message';
  settings.autoTag.autoGenerate = false;
  const dispatched = [];
  await generation.handleMessageImagePrompts(0, false, (...args) => dispatched.push(args));
  assert.deepEqual(dispatched, []);
  await generation.handleMessageImagePrompts(0, true, (...args) => dispatched.push(args));
  assert.deepEqual(dispatched, [['direct-fixture', 0, 0]]);
  assert.equal(generation.consumeAutoGenerate('direct-fixture', 0, 0, 0), 'force');
});
