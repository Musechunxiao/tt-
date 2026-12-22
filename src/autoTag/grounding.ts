/**
 * 画面与正文的对应性校验(防「提示词完全不符合剧情」)。
 *
 * 为什么不能只看 prompt:模型跑偏时产出的是**语法完全合法**的 tag 串,
 * parseImagePlan 的每一条都会通过——位置合法、tag 非空、size 合法、数量够。
 * 单看串本身无法判定它是否忠于正文。所以让模型在输出里附带 evidence
 * (从正文摘抄的短语),这里把 evidence 与正文做比对。
 *
 * ⚠⚠ 这里曾经太严,把正常输出全判成失败:模型给的常是**压缩摘抄**——
 * 「将四份密密麻麻...齐刷刷高举过头顶」,用省略号跳过中间几个字。而旧实现把
 * 省略号当标点删掉,要求删除后的整串在原文里连续出现,于是这种写法永远匹配不上,
 * 用户侧表现就是「一直解析失败」。所以:
 *
 * 1. 省略号是**语义分隔符**,不是标点:按它把 evidence 切开,每段独立在原文里找,
 *    按出现顺序校验。这正是「摘抄时省略了中间几个字」的准确读法。
 * 2. 判定分档(见 GroundingMode):
 *    - off     不校验,直接放过;
 *    - lenient 默认。要求多数片段命中即通过——模型漏抄一两段、或把标点
 *              写成别的样子,不该让出图彻底失败;
 *    - strict  要求每个片段都命中,适合拿它当质量闸门的场景。
 * 3. 依据缺失(空/<4 字)恒放过:老协议与不听话的模型不该因此拿不到图。
 *
 * 设计原则:**质量守卫绝不能变成可用性闸门**。校验的意义是把明显跑偏挡在出图前,
 * 而不是让一次判断失误导致用户一张图都拿不到。
 */

/** 比对前归一:全角转半角、去空白和标点、英文小写。省略号须先切分再调用。 */
export function normalizeForMatch(text: string): string {
  return String(text ?? '')
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[\u3000]/g, ' ')
    .replace(/[\s\u00A0]+/g, '')
    .replace(/[，。！？、；：""''（）《》〈〉【】…—·,.!?;:"'()\[\]<>]/g, '')
    .toLowerCase();
}

/** 省略号的几种写法:半角三点、全角省略号、数学省略号、以及连写的句点。 */
const ELLIPSIS = /\.{2,}|…+|⋯+|\u2026+|。{2,}/g;

/**
 * 把 evidence 切成若干片段(按省略号)。
 *
 * 中文作者/模型常写「A...B」表示"A 与 B 之间略去若干字"。切完每段都要够长才有区分度,
 * 太短的片段(「她」「的」)到处都是,留在里面只会让校验形同虚设。
 */
export function splitEvidenceParts(evidence: string): string[] {
  return String(evidence ?? '')
    .split(ELLIPSIS)
    .map(part => normalizeForMatch(part))
    .filter(part => part.length >= MIN_PART_CHARS);
}

/** 片段太短时逐字比对没有区分度(「她」「的」这种子串到处都是),低于该长度不采信。 */
const MIN_PART_CHARS = 3;
/** evidence 归一后短于此长度视为「没给依据」。 */
const MIN_EVIDENCE_CHARS = 4;

/**
 * 片段是否按顺序出现在正文里。
 *
 * 顺序校验而不是集合校验:打乱顺序拼出来的话是编的,不是摘抄的。
 * 从上一个命中点的**之后**继续找,避免同一个位置被两个片段共用。
 */
export function partsInOrder(haystack: string, parts: readonly string[]): boolean {
  let cursor = 0;
  for (const part of parts) {
    const at = haystack.indexOf(part, cursor);
    if (at < 0) return false;
    cursor = at + part.length;
  }
  return true;
}

/** 校验严格度。 */
export type GroundingMode = 'strict' | 'lenient' | 'off';

/** 宽松档:片段命中比例达到该值即通过(模型漏抄一两段的余量)。 */
const LENIENT_RATIO = 0.6;

export type GroundingVerdict =
  /** 通过:依据就在它声明的段落里。 */
  | { ok: true; reason: 'matched' }
  /** 通过(宽松档):多数片段命中,少数漏抄。 */
  | { ok: true; reason: 'mostly-matched'; hits: number; total: number }
  /** 未提供依据:不做强校验。 */
  | { ok: true; reason: 'absent' }
  /** 校验关闭。 */
  | { ok: true; reason: 'disabled' }
  /** 引文片段来自不同段落，不能拼成同一处正文依据。 */
  | { ok: false; reason: 'mixed-evidence'; hint: string }
  /** 依据在别处:位置选错。 */
  | { ok: false; reason: 'wrong-position'; hint: string }
  /** 依据不存在:疑似幻觉。 */
  | { ok: false; reason: 'fabricated'; hint: string };

export interface GroundingInput {
  /** 模型给的原文依据。 */
  evidence: string;
  /** 模型声明的位置 ID(如 P3)。 */
  position: string;
  /** 固定标记覆盖多个正文段时，可在这些段中查找该标记的引文。 */
  allowedPositions?: readonly string[];
  /** 本楼全部段落(id + 正文)。 */
  segments: readonly { id: string; text: string }[];
}

/** 单个段落与 evidence 的匹配程度。 */
function scoreSegment(segmentText: string, parts: readonly string[]): { hits: number; whole: boolean } {
  const haystack = normalizeForMatch(segmentText);
  const whole = parts.length > 0 && partsInOrder(haystack, parts);
  let cursor = 0;
  let hits = 0;
  for (const part of parts) {
    const at = haystack.indexOf(part, cursor);
    if (at < 0) continue;
    hits += 1;
    cursor = at + part.length;
  }
  return { hits, whole };
}

/**
 * 判定一条画面是否忠于正文。
 *
 * 顺序:完整命中 → 宽松档按比例命中 → 换段找 → 判幻觉。
 * 「换段找」用的是同样的比例口径,否则宽松档下会把位置选错误报成幻觉。
 */
export function checkGrounding(input: GroundingInput, mode: GroundingMode = 'lenient'): GroundingVerdict {
  if (mode === 'off') return { ok: true, reason: 'disabled' };

  const parts = splitEvidenceParts(input.evidence);
  const normalized = normalizeForMatch(input.evidence);
  if (normalized.length < MIN_EVIDENCE_CHARS || !parts.length) return { ok: true, reason: 'absent' };

  const need = mode === 'strict' ? parts.length : Math.max(1, Math.ceil(parts.length * LENIENT_RATIO));
  const allowed = new Set([input.position, ...(input.allowedPositions ?? [])]);
  const scores = input.segments.map(segment => ({
    id: segment.id,
    text: normalizeForMatch(segment.text),
    ...scoreSegment(segment.text, parts),
    allowed: allowed.has(segment.id),
  }));
  const ownScores = scores.filter(score => score.allowed);
  const whole = ownScores.find(score => score.whole);
  if (whole) return { ok: true, reason: 'matched' };

  let bestOwn: (typeof scores)[number] | undefined;
  for (const score of ownScores) if (!bestOwn || score.hits > bestOwn.hits) bestOwn = score;
  if (mode === 'lenient' && bestOwn && bestOwn.hits >= need) {
    // Leniency may forgive a missing/typoed quote fragment, not silently borrow
    // that fragment from an adjacent paragraph and claim one coherent source.
    const missingFoundElsewhere = parts.some(part => !bestOwn!.text.includes(part)
      && scores.some(score => score.id !== bestOwn!.id && score.text.includes(part)));
    if (!missingFoundElsewhere) {
      return { ok: true, reason: 'mostly-matched', hits: bestOwn.hits, total: parts.length };
    }
  }

  let bestOther: (typeof scores)[number] | undefined;
  for (const score of scores) {
    if (score.allowed) continue;
    if (score.hits >= need && (!bestOther || score.hits > bestOther.hits)) bestOther = score;
  }
  if (bestOther) {
    return {
      ok: false,
      reason: 'wrong-position',
      hint: `这张图的依据「${input.evidence}」出现在 ${bestOther.id}，不在你声明的 ${input.position}。`
        + 'position 必须是画面所需事实刚刚完整成立的那一段的编号；请改填正确的 P编号，或改选该段真正成立的画面。',
    };
  }

  const matchingParts = parts.filter(part => scores.some(score => score.text.includes(part)));
  const contributors = scores.filter(score => parts.some(part => score.text.includes(part)));
  if (contributors.length > 1 && matchingParts.length >= need) {
    const ids = contributors.map(score => score.id).join('、');
    return {
      ok: false,
      reason: 'mixed-evidence',
      hint: `这张图的依据「${input.evidence}」把 ${ids} 的片段拼在一起，不是同一段里的连续原文。`
        + '请从单一 P 段复制一小段连续原文，并让 position 与该段一致。',
    };
  }

  return {
    ok: false,
    reason: 'fabricated',
    hint: `这张图的依据「${input.evidence}」在目标正文里找不到。tag 里的每一项都必须来自正文：`
      + '不要照抄示例、不要沿用上一楼画面的内容、不要凭题材想象补人物或场景。请重写这张图的 tag，'
      + 'evidence 请从对应那段**照抄连续原文**（可以短，但别用省略号跳字），或直接抄一整句。',
  };
}

/** 整批画面的校验聚合。只在**有依据却对不上**时判失败。 */
export type PlanGrounding = { ok: true; message?: undefined } | { ok: false; message: string };

export function checkPlanGrounding(
  images: readonly GroundingInput[],
  mode: GroundingMode = 'lenient',
): PlanGrounding {
  const failures: string[] = [];
  for (const [index, image] of images.entries()) {
    const verdict = checkGrounding(image, mode);
    if (verdict.ok === false) {
      failures.push(`images[${index}]：${verdict.hint}`);
    }
  }
  if (!failures.length) return { ok: true };
  return { ok: false, message: `画面与正文对不上（${failures.length} 处）：\n${failures.join('\n')}` };
}

/** Shared parser-to-validator seam; all runners use the same trusted marker scope. */
export function checkImagePlanGrounding(
  plan: { images: readonly { evidence: string; position: string; groundingPositions?: readonly string[] }[] },
  segments: GroundingInput['segments'],
  mode: GroundingMode = 'lenient',
): PlanGrounding {
  return checkPlanGrounding(plan.images.map(image => ({
    evidence: image.evidence,
    position: image.position,
    allowedPositions: image.groundingPositions,
    segments,
  })), mode);
}

export function assertImagePlanGrounding(
  plan: Parameters<typeof checkImagePlanGrounding>[0],
  segments: GroundingInput['segments'],
  mode: GroundingMode = 'lenient',
): void {
  const result = checkImagePlanGrounding(plan, segments, mode);
  if (!result.ok) throw new Error(result.message);
}
