import { getContext, type STEventSource } from '@/st/context';
import { settings, isCurrentChatExcluded } from '@/state/settings';
import { STREAM_SCENE_SUBJECT_RULE } from './sceneRules';

const KEY = 'bbi_stream_marker_rule';
let warned = false;
let eligibleGeneration = false;
let generationRule = '';
let generationCountRule = '';
let messageGenerationRule = '';
const bound = new WeakSet<STEventSource>();
const enabled = () => Boolean(settings.enabled && settings.autoTag.enabled && !isCurrentChatExcluded());
const active = () => enabled() && (settings.autoTag.promptSource === 'message' || settings.autoTag.streamGen);
export function markerCountRuleText(min: number, max: number): string {
  return `【本次配图数量约束（柏宝绘）】
本楼配图数量控制在 ${min}~${max} 张之间，统计整条正文的 [img: 中文画面意图] 标记数，不是漫画页内的画格数。${min === max ? `本次必须恰好 ${max} 个标记。` : `在此范围内按真实视觉事件选择数量，不要求接近上限 ${max}。`}
只在正式剧情正文中放标记；字数统计、信息小结、状态栏、选项和规则示例中不放配图标记，也不复述标记格式。
${STREAM_SCENE_SUBJECT_RULE}
本次插件数量范围与选图条件优先；已有提示中的不同数量或按字数均匀插图要求以本条为准。按真实视觉事件和剧情节奏选择位置，自然分散放置，不集中在开头或结尾。${min === 0 ? '没有值得绘制的事件可以不放标记。' : `从符合人物在场条件、且有事实依据的候选中满足至少 ${min} 个标记。`}不得为了凑数编造人物、动作或剧情；结束前核对数量和分布。`;
}
export function markerRuleText(min: number, max: number): string {
  return `【正文配图标记规则】
写剧情时，在值得配图的段落之后放单独一行 [img: 一句中文画面意图]。每条意图不超过30字，不写英文tag。
标记对应一个有视觉价值的事件，意图中点明主要女性角色及其动作、互动或状态；位置服从事件发展和自然阅读节奏。
${markerCountRuleText(min, max)}`;
}
export function messagePromptRuleText(min: number, max: number): string {
  return `【正文生图标签规则｜柏宝绘】
生成正式剧情正文时，只在确有值得绘制的视觉瞬间时，于对应段落后另起一行输出完整标签。格式依次为开标签 <bbi_image>、基于当前画面的英文自然语言 caption 或英文视觉关键词、必填的 <size>portrait</size> 或 <size>landscape</size>、闭标签 </bbi_image>。提示词必须是能直接用于生图的具体画面内容；构图、光线和审美按正文与既有设定决定，不预设固定画风。
每个独立画面最多输出一个标签；只输出完整闭合的 <bbi_image>…</bbi_image>，不输出 [img:]、JSON、代码围栏、额外说明或“提示词如下”等文字。上下文里的既有标签只作连续性参考，不要照抄或重复已经有标签的画面。没有值得绘制的画面时输出零个标签，不为凑数编造内容。
本次最多 ${max} 个新标签；${min > 0 ? `有足够清晰且互不重复的视觉事件时，以 ${min}～${max} 个为目标，` : ''}标签只放视觉提示词和 size 字段。不要解释或复述本规则。`;
}
export function syncMarkerInjection(): void {
  const ctx = getContext();
  if (ctx?.setExtensionPrompt) {
    try {
      const content = !active() || !eligibleGeneration ? ''
        : settings.autoTag.promptSource === 'message' ? messageGenerationRule : generationRule;
      ctx.setExtensionPrompt(KEY, content, 1, 1, false, 0, () => eligibleGeneration && active());
    } catch (error) { console.warn('[BBI][AutoTagDebug] marker-inject:register-failed', String(error)); }
  } else if (active() && !ctx?.eventTypes.GENERATE_AFTER_DATA && !warned) {
    warned = true; toastr.info('当前客户端未提供标记注入接口；无标记时使用整楼分析，请更新客户端以使用自动注入', '柏宝绘');
  }
}

function messageText(message: Record<string, unknown>): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map(part => part && typeof part === 'object' && typeof part.text === 'string' ? part.text : '').join('\n');
}

/** Final request guard: Generate emits this after assembly; generateRaw tag requests do not. */
export function ensureMarkerInRequest(data: unknown, dryRun: unknown): boolean {
  if (!eligibleGeneration || dryRun || !active() || !data || typeof data !== 'object') return false;
  const request = data as { prompt?: unknown; messages?: unknown };
  // TauriTavern/SillyTavern Generate emits { prompt: ChatMsg[] }, before sendOpenAIRequest builds { messages }.
  const messages = Array.isArray(request.prompt) ? request.prompt : request.messages;
  if (!Array.isArray(messages)) return false; // Text completion retains its native extension prompt path.
  if (settings.autoTag.promptSource === 'message') {
    if (!messageGenerationRule) return false;
    const present = messages.some(message => message && typeof message === 'object' &&
      ['system', 'developer'].includes(message.role) && messageText(message).includes(messageGenerationRule));
    if (present) return true;
    let at = messages.length;
    while (at > 0 && messages[at - 1]?.role === 'assistant') at--;
    messages.splice(at, 0, { role: 'system', content: messageGenerationRule });
    console.info('[BBI][AutoTagDebug] marker-inject:verified', JSON.stringify({ path: 'message-image-prompts', messages: messages.length }));
    return true;
  }
  const rulePresent = messages.some(message => message && typeof message === 'object' &&
    ['system', 'developer'].includes(message.role) && /【正文配图标记/.test(messageText(message)) && /\[img:/.test(messageText(message)));
  if (rulePresent) {
    // Reuse the world's drawing rules, but don't let their old count or word density
    // silently replace this generation's frozen plugin range. Never edits the book.
    const countPresent = messages.some(message => message && typeof message === 'object' &&
      ['system', 'developer'].includes(message.role) && messageText(message).includes(generationCountRule));
    if (countPresent) {
      console.info('[BBI][AutoTagDebug] marker-inject:verified', JSON.stringify({ path: 'existing-rule', messages: messages.length }));
      return true;
    }
  }
  // Keep all existing messages and their order, including assistant prefills.
  let at = messages.length;
  while (at > 0 && messages[at - 1]?.role === 'assistant') at--;
  messages.splice(at, 0, { role: 'system', content: rulePresent ? generationCountRule : generationRule });
  console.info('[BBI][AutoTagDebug] marker-inject:verified', JSON.stringify({ path: rulePresent ? 'count-override' : 'final-request', messages: messages.length }));
  return true;
}

export function bindMarkerInjection(): void {
  const ctx = getContext();
  if (!ctx?.eventSource || bound.has(ctx.eventSource)) return;
  bound.add(ctx.eventSource);
  ctx.eventSource.on(ctx.eventTypes.GENERATION_STARTED, (type: unknown, _options: unknown, dryRun: unknown) => {
    eligibleGeneration = !dryRun && typeof type === 'string' && type !== 'quiet' && type !== 'impersonate';
    generationRule = eligibleGeneration && settings.autoTag.promptSource !== 'message' && settings.autoTag.streamGen
      ? markerRuleText(settings.autoTag.minImages, settings.autoTag.maxImages) : '';
    generationCountRule = eligibleGeneration && settings.autoTag.promptSource !== 'message' && settings.autoTag.streamGen
      ? markerCountRuleText(settings.autoTag.minImages, settings.autoTag.maxImages) : '';
    messageGenerationRule = eligibleGeneration && settings.autoTag.promptSource === 'message'
      ? messagePromptRuleText(settings.autoTag.minImages, settings.autoTag.maxImages) : '';
    syncMarkerInjection(); // Restore rules cleared by the host since plugin startup.
  });
  ctx.eventSource.on(ctx.eventTypes.GENERATE_AFTER_DATA || 'generate_after_data', ensureMarkerInRequest);
  for (const event of [ctx.eventTypes.GENERATION_ENDED, ctx.eventTypes.GENERATION_STOPPED, ctx.eventTypes.CHAT_CHANGED]) {
    if (event) ctx.eventSource.on(event, () => {
      eligibleGeneration = false; generationRule = ''; generationCountRule = ''; messageGenerationRule = ''; syncMarkerInjection();
    });
  }
}
