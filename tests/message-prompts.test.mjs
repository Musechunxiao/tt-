import test from 'node:test';
import assert from 'node:assert/strict';
import * as generation from './.dist/generation.mjs';
const { extractMessageImagePrompts } = generation;

test('extracts an existing bbi_image prompt without using surrounding prose', () => {
  const rawTag = '<bbi_image>窗边的蓝色陶杯</bbi_image>';
  const source = `她推开窗，桌上放着蓝色陶杯。\n${rawTag}`;

  const [prompt] = extractMessageImagePrompts(source);

  assert.deepEqual(
    { seq: prompt.seq, rawTag: prompt.rawTag, tag: prompt.content.tag },
    { seq: 0, rawTag, tag: '窗边的蓝色陶杯' },
  );
});

test('skips unusable and masked tags without renumbering original message slots', () => {
  const first = '<bbi_image>雨夜里的蓝色陶杯</bbi_image>';
  const empty = '<bbi_image><size>portrait</size></bbi_image>';
  const pending = '<bbi_image><pending>queued</pending>unfinished prompt</bbi_image>';
  const nested = '<bbi_image>outer <bbi_image>inner prompt</bbi_image>';
  const thinking = '<think>analysis <bbi_image>thinking-only prompt</bbi_image></think>';
  const draft = '<draft>draft text <bbi_image>draft-only prompt</bbi_image></draft>';
  const comment = '<!-- hidden <bbi_image>comment-only prompt</bbi_image> -->';
  const custom = '<discard>hidden <bbi_image>custom-strip prompt</bbi_image></discard>';
  const last = '<bbi_image>正文已有的第二条提示词</bbi_image>';
  const source = [first, empty, pending, nested, thinking, draft, comment, custom, last, '<bbi_image>unclosed'].join('\n');

  const prompts = extractMessageImagePrompts(source, ['discard']);

  assert.deepEqual(prompts.map(item => item.seq), [0, 8]);
  assert.deepEqual(prompts.map(item => item.rawTag), [first, last]);
  assert.deepEqual(prompts.map(item => item.content.tag), ['雨夜里的蓝色陶杯', '正文已有的第二条提示词']);
});

test('preserves raw bytes and delegates prompt field semantics to the existing tag parser', () => {
  const rawTag = '<bbi_image>雨后路牌：“HELLO”<nl>A sign after rain says “HELLO”.</nl><negative>extra people</negative><characters>[{"name":"小林","tag":"short black hair, blue eyes","nl":"A young man with short black hair and blue eyes."}]</characters><size>landscape</size></bbi_image>';
  const source = `小说正文：小林读着“HELLO”。\r\n${rawTag}\r\n后续文字。`;

  const [prompt] = extractMessageImagePrompts(source);

  assert.equal(prompt.seq, 0);
  assert.equal(prompt.rawTag, rawTag);
  assert.deepEqual(prompt.content, {
    tag: '雨后路牌：“HELLO”',
    nl: 'A sign after rain says “HELLO”.',
    negative: 'extra people',
    characters: [{ name: '小林', tag: 'short black hair, blue eyes', nl: 'A young man with short black hair and blue eyes.' }],
    size: 'landscape',
  });
});

test('does not synthesize a prompt from prose or accept an unmatched opener', () => {
  const rawTag = '<bbi_image>窗边的蓝色陶杯</bbi_image>';
  const source = `她推开窗，桌上放着蓝色陶杯。\n${rawTag}\n<bbi_image>没有闭合的提示词`;

  const prompts = extractMessageImagePrompts(source);

  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].rawTag, rawTag);
  assert.equal(prompts[0].content.tag, '窗边的蓝色陶杯');
  assert.notEqual(prompts[0].content.tag, '她推开窗，桌上放着蓝色陶杯。');
});

test('main-model rule requests direct complete image tags and never stream intent markers', () => {
  const rule = generation.messagePromptRuleText(0, 4);
  assert.match(rule, /<bbi_image>/);
  assert.match(rule, /<size>portrait<\/size>/);
  assert.match(rule, /<size>landscape<\/size>/);
  assert.match(rule, /不输出 \[img:\]/);
  assert.match(rule, /没有值得绘制的画面时输出零个标签/);
});
