/**
 * 画面与正文的对应性校验(防「提示词完全不符合剧情」)。
 *
 * 为什么不能只看 prompt:模型跑偏时产出的是**语法完全合法**的 tag 串,
 * parseImagePlan 的每一条都会通过——位置合法、tag 非空、size 合法、数量够。
 * 单看串本身无判定它是否忠于正文。所以让模型在输出里附带 evidence(从它自己
 * 声明的那一段逐字摘抄的短语),这里把 evidence 与**那一段原文**做比对。
 *
 * ⚠ 判定口径刻意保守:只挡「压根对不上」这一类,不追求语义相似度。
 * - evidence 为空 → 不判(老协议/模型忽略该要求),交由调用方决定要不要重试;
 * - evidence 能在它声明的段落里逐字找到 → 通过(这是它真的照着这段写的最强证据);
 * - evidence 不在该段、但在**本楼别处**能找到 → 位置选错(通常是选了相邻段),
 *   用另一类错误信息提示改 position;
 * - 哪儿都找不到 → 幻觉,应重试。
 *
 * 归一化只做「视觉上等同」的处理:全半角、空白、标点。不做同义词、不做翻译——
 * 一旦引入模糊匹配,模型编一句听起来相关的话也能蒙混过关,校验就失去意义。
 */

/** 比对用的最小归一:去掉一切空白与标点、全角转半角、英文小写。 */
export function normalizeForMatch(text: string): string {
  return String(text ?? '')
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[\u3000]/g, ' ')
    .replace(/[\s\u00A0]+/g, '')
    .replace(/[，。！？、；：""''（）《》〈〉【】…—·,.!?;:"'()\[\]<>]/g, '')
    .toLowerCase();
}

/** evidence 太短时逐字比对没有区分度(「她」「的」这种子串到处都是),低于该长度不采信。 */
const MIN_EVIDENCE_CHARS = 4;

export type GroundingVerdict =
  /** 通过:依据就在它声明的段落里。 */
  | { ok: true; reason: 'matched' }
  /** 未提供依据:不做强校验(返回 ok 但带标记,调用方按配置决定是否重试)。 */
  | { ok: true; reason: 'absent' }
  /** 依据在别处:位置选错。 */
  | { ok: false; reason: 'wrong-position'; hint: string }
  /** 依据不存在:疑似幻觉。 */
  | { ok: false; reason: 'fabricated'; hint: string };

export interface GroundingInput {
  /** 模型给的原文依据。 */
  evidence: string;
  /** 模型声明的位置 ID(如 P3)。 */
  position: string;
  /** 本楼全部段落(id + 正文)。 */
  segments: readonly { id: string; text: string }[];
}

/**
 * 判定一条画面是否忠于正文。
 *
 * ⚠ 段落文本本身已被清洗(去掉了思维链/自定义标签),但正文事实都在里面,
 * 所以逐字比对成立。模型若摘抄了被清洗掉的旁注,会被判成 fabricated ——
 * 这是对的:那种内容本来就不该进画面。
 */
export function checkGrounding(input: GroundingInput): GroundingVerdict {
  const evidence = normalizeForMatch(input.evidence);
  if (evidence.length < MIN_EVIDENCE_CHARS) return { ok: true, reason: 'absent' };

  const own = input.segments.find(segment => segment.id === input.position);
  if (own && normalizeForMatch(own.text).includes(evidence)) return { ok: true, reason: 'matched' };

  const elsewhere = input.segments.find(
    segment => segment.id !== input.position && normalizeForMatch(segment.text).includes(evidence),
  );
  if (elsewhere) {
    return {
      ok: false,
      reason: 'wrong-position',
      hint: `这张图的依据「${input.evidence}」出现在 ${elsewhere.id}，不在你声明的 ${input.position}。`
        + 'position 必须是画面所需事实刚刚完整成立的那一段的编号；请改填正确的 P编号，或改选该段真正成立的画面。',
    };
  }
  return {
    ok: false,
    reason: 'fabricated',
    hint: `这张图的依据「${input.evidence}」在目标正文里找不到。tag 里的每一项都必须来自正文：`
      + '不要照抄示例、不要沿用上一楼画面的内容、不要凭题材想象补人物或场景。请重写这张图的 tag，'
      + '并让 evidence 逐字摘抄它对应的那段正文。',
  };
}

/**
 * 整批画面的校验聚合。
 *
 * 只在**有依据却对不上**时判失败(那才是真跑偏);依据缺失按 absent 放过,
 * 免得模型偶发漏字段就整批重试、白白烧掉重试次数还拖慢出图。
 */
export type PlanGrounding = { ok: true; message?: undefined } | { ok: false; message: string };

export function checkPlanGrounding(images: readonly GroundingInput[]): PlanGrounding {
  const failures: string[] = [];
  for (const [index, image] of images.entries()) {
    const verdict = checkGrounding(image);
    if (verdict.reason === 'wrong-position' || verdict.reason === 'fabricated') {
      failures.push(`images[${index}]：${verdict.hint}`);
    }
  }
  if (!failures.length) return { ok: true };
  return { ok: false, message: `画面与正文对不上（${failures.length} 处）：\n${failures.join('\n')}` };
}
