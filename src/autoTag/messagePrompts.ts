import { markForAutoGenerate } from '@/floor/autoGenerate';
import { maskStreamStorySource } from '@/autoTag/clean';
import { getContext, isAiStoryMessage } from '@/st/context';
import { IMAGE_TAG_FIND_REGEX, parseImageTagContent } from '@/st/imageTagRegex';
import { isSameMessage } from '@/st/messageEdit';
import { settings } from '@/state/settings';

export interface MessageImagePrompt {
  /** Zero-based slot order in the original message, including unusable tags. */
  seq: number;
  /** Original tag bytes, retained for stable ownership and diagnostics. */
  rawTag: string;
  /** Existing structured prompt fields parsed by the same reader as image cards. */
  content: ReturnType<typeof parseImageTagContent>;
}

/** Extract only complete, renderable image prompts already written in the message. */
export function extractMessageImagePrompts(source: string, stripTags: string[] = []): MessageImagePrompt[] {
  const visible = maskStreamStorySource(source, stripTags);
  return [...source.matchAll(new RegExp(IMAGE_TAG_FIND_REGEX))].flatMap((match, seq) => {
    const rawTag = match[0];
    if (visible.slice(match.index, match.index + rawTag.length) !== rawTag
      || /<bbi_image>/i.test(rawTag.slice('<bbi_image>'.length))) return [];
    const content = parseImageTagContent(rawTag);
    if (!content.tag.trim() || content.pending !== undefined) return [];
    return [{ seq, rawTag, content }];
  });
}

/**
 * Message-backed mode never generates prompt text. It only hands existing tags
 * to the regular slot generator, preserving the normal backend, queue and history.
 */
export async function handleMessageImagePrompts(
  floor: number,
  manual: boolean,
  startMarkedFloorGeneration: (chatId: string, floor: number, swipeId: number) => void,
): Promise<void> {
  const context = getContext();
  const chatId = context?.getCurrentChatId?.() ?? '';
  const message = context?.chat[floor];
  if (!context || !chatId || !message || !isAiStoryMessage(message)) return;

  const extracted = extractMessageImagePrompts(message.mes, settings.excludes.customStripTags);
  if (!extracted.length) {
    if (manual) toastr.info('本楼没有可直接出图的 <bbi_image> 提示词；请由正文生成模型先输出完整图片标签');
    return;
  }

  if (!settings.autoTag.autoGenerate && !manual) return;
  const source = message.mes;
  const swipeId = typeof message.swipe_id === 'number' ? message.swipe_id : 0;
  const current = getContext();
  if (!settings.enabled || settings.autoTag.promptSource !== 'message'
    || (!manual && (!settings.autoTag.enabled || !settings.autoTag.autoGenerate))
    || current?.getCurrentChatId() !== chatId || !current.chat[floor] || !isSameMessage(current.chat[floor], message)
    || message.mes !== source || (message.swipe_id ?? 0) !== swipeId) return;
  for (const prompt of extracted) {
    markForAutoGenerate(chatId, floor, swipeId, prompt.seq, manual ? 'force' : 'auto');
  }
  startMarkedFloorGeneration(chatId, floor, swipeId);
}
