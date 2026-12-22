import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from './.dist/api.mjs';
const ok = (name, condition, detail = '') => test(name, () => assert.ok(condition, detail));

/* ------------------- 画面与正文对应性校验(防跑偏) ------------------- */
{
  const segs = [
    { id: 'P1', text: '她推开门时，雨水顺着伞骨滴在玄关的瓷砖上。' },
    { id: 'P2', text: '「你回来了。」他从厨房探出头，手里还端着一碗热汤。' },
  ];
  const g = api.checkGrounding;

  ok('依据命中本段通过', g({ evidence: '雨水顺着伞骨滴在玄关', position: 'P1', segments: segs }).reason === 'matched');
  ok('依据不在本段但在别处 → 位置选错',
    g({ evidence: '手里还端着一碗热汤', position: 'P1', segments: segs }).reason === 'wrong-position');
  ok('位置选错的提示会点名正确的段',
    /出现在 P2/.test(g({ evidence: '手里还端着一碗热汤', position: 'P1', segments: segs }).hint ?? ''));
  ok('正文没有的依据 → 判幻觉',
    g({ evidence: '她穿着白色的长裙站在教室', position: 'P1', segments: segs }).reason === 'fabricated');
  ok('幻觉提示点名不许照抄示例',
    /不要照抄示例/.test(g({ evidence: '白色的长裙站在教室', position: 'P1', segments: segs }).hint ?? ''));
  ok('空依据不判失败', g({ evidence: '', position: 'P1', segments: segs }).reason === 'absent');
  ok('过短依据不采信', g({ evidence: '她', position: 'P1', segments: segs }).reason === 'absent');
  ok('标点与空白归一后仍命中',
    g({ evidence: '雨水 顺着伞骨 滴在玄关，', position: 'P1', segments: segs }).reason === 'matched');
  ok('全角标点归一', api.normalizeForMatch('，。！？') === '' && api.normalizeForMatch('ＡＢ') === 'ab');
  ok('位置不存在但依据在别处 → 位置选错',
    g({ evidence: '雨水顺着伞骨滴在玄关', position: 'P9', segments: segs }).reason === 'wrong-position');
  ok('位置不存在且依据也没有 → 幻觉',
    g({ evidence: '她穿着白色的长裙站在教室', position: 'P9', segments: segs }).reason === 'fabricated');

  const many = api.checkPlanGrounding([
    { evidence: '雨水顺着伞骨滴在玄关', position: 'P1', segments: segs },
    { evidence: '她穿着白色的长裙站在教室', position: 'P2', segments: segs },
  ]);
  ok('一批里有一张跑偏 → 整批判失败', many.ok === false);
  ok('失败信息标出第几张', many.ok === false && /images\[1\]/.test(many.message));
  ok('全部对上才通过', api.checkPlanGrounding([
    { evidence: '雨水顺着伞骨滴在玄关', position: 'P1', segments: segs },
    { evidence: '手里还端着一碗热汤', position: 'P2', segments: segs },
  ]).ok === true);
  ok('缺依据不算失败', api.checkPlanGrounding([{ evidence: '', position: 'P1', segments: segs }]).ok === true);
}

/* ---------- 回归:省略号压缩摘抄不得被判成幻觉(a1111.7 用户实测) ---------- */
{
  // 用户实际报的两条 evidence —— 带省略号跳字,是模型的正常写法
  const seg = '她将四份密密麻麻的档案齐刷刷高举过头顶，四台平板屏幕泛着幽蓝冰冷的冷光，映照得清清楚楚。';
  const segs = [{ id: 'P1', text: seg }];
  const g = api.checkGrounding;

  ok('省略号摘抄①不再判幻觉',
    g({ evidence: '将四份密密麻麻...齐刷刷高举过头顶', position: 'P1', segments: segs }).reason === 'matched');
  ok('省略号摘抄②不再判幻觉',
    g({ evidence: '四台平板屏幕泛着幽蓝冰冷的冷光...映照得清清楚楚', position: 'P1', segments: segs }).reason === 'matched');
  ok('省略号摘抄在 strict 档也过',
    g({ evidence: '将四份密密麻麻...齐刷刷高举过头顶', position: 'P1', segments: segs }, 'strict').reason === 'matched');
  ok('全角省略号同样切分',
    g({ evidence: '四份密密麻麻…齐刷刷高举过头顶', position: 'P1', segments: segs }).reason === 'matched');
  ok('splitEvidenceParts 按省略号切且滤短段',
    JSON.stringify(api.splitEvidenceParts('四份密密麻麻...齐刷刷高举过头顶')) === JSON.stringify(['四份密密麻麻', '齐刷刷高举过头顶']),
    JSON.stringify(api.splitEvidenceParts('四份密密麻麻...齐刷刷高举过头顶')));
  ok('顺序校验:倒序拼起来不算命中',
    api.partsInOrder('齐刷刷高举过头顶四份密密麻麻', ['四份密密麻麻', '齐刷刷高举过头顶']) === false);
  ok('顺序校验:正序命中', api.partsInOrder('四份密密麻麻的档案齐刷刷高举过头顶', ['四份密密麻麻', '齐刷刷高举过头顶']) === true);

  // 宽松/严格/关闭三档
  ok('off 档恒通过', g({ evidence: '完全瞎编的内容xyz', position: 'P1', segments: segs }, 'off').reason === 'disabled');
  ok('off 档空依据也通过', g({ evidence: '', position: 'P1', segments: segs }, 'off').ok === true);
  const twoOfThree = '四份密密麻麻...齐刷刷高举过头顶...幽蓝冰冷的冷光';
  ok('宽松档:三段命中两段即过',
    g({ evidence: twoOfThree, position: 'P1', segments: segs }, 'lenient').ok === true);
  ok('严格档:少一段就不过',
    g({ evidence: '四份密密麻麻...齐刷刷高举过头顶...完全不存在的一段', position: 'P1', segments: segs }, 'strict').ok === false);
  ok('宽松档也不放过纯瞎编',
    g({ evidence: '她穿着白色长裙站在教室窗边', position: 'P1', segments: segs }).reason === 'fabricated');

  // 省略号+位置选错仍要判对
  const segs2 = [
    { id: 'P1', text: '甲在门边站着。' },
    { id: 'P2', text: '她将四份档案齐刷刷高举过头顶。' },
  ];
  ok('省略号依据落在别段 → 判位置选错',
    g({ evidence: '四份档案...高高举过头顶', position: 'P1', segments: segs2 }).ok === false);

  // 设置项
  ok('grounding 默认 lenient', api.normalizeAutoTagGrounding(undefined) === 'lenient');
  ok('grounding 只认 strict/off', api.normalizeAutoTagGrounding('strict') === 'strict'
    && api.normalizeAutoTagGrounding('off') === 'off'
    && api.normalizeAutoTagGrounding('bogus') === 'lenient');
}
