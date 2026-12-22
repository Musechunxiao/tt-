/**
 * Metheus / MOSS-Image 的提示词规范。
 *
 * 这份规范只给 webui(Metheus) 自动 tag 使用；NAI 仍从 state/settings.ts 的 NAI
 * 规范槽读取。MOSS-Image 官方同时接受自然语言、tag 串和实验性的 Layout JSON，
 * 因而这里不再套用旧的 danbooru-only 模型规则。
 */

export const DEFAULT_MOSS_SPEC = `【Metheus / MOSS-Image 提示词规范】
目标：生成直接交给 Moss 模型的单张图提示词。NAI 是另一条后端协议；本段规则只适用于 Metheus/Moss。

一、选择写法
- 普通场景以一段连贯、具体的**英文**自然语言 caption 为主。Every caption and tag string must be written in English.
- 需要标签串时按“Quality → Score → Meta → Year → Character → Series → Artist → General”的顺序组织，标签也必须使用英文描述；
  不要把标签顺序写成旧模型的固定 danbooru 规则，也不要堆 40～70 个空泛标签。
- 官方另有实验性 Layout JSON，但自动配图协议当前不生成 Layout；本路径只输出 caption 或有序 tag 字符串。

二、普通 caption 必须包含
- 画面主体与数量、人物关系、可见外貌、衣着、动作、接触点、表情和视线；人物关系要明确，不把两个人的动作混在一起。
- 场景与空间关系：前后层次、主体位置、景别、视角、环境物件、光线、材质、色盘和整体情绪。
- 风格只写一个主要方向，避免互相冲突的媒介、年代或渲染方式；不写心理、剧情结论、对白或不可见的时间跨度。
- 画面里要出现的文字必须逐字保留原语言、大小写和标点；visible text remains verbatim in its original language. 这是可见文字的明确例外，不要翻译；确需换行时使用两个字符 \\n 表示，避免输出里的实际换行在插件协议归一化时被折成空格。模型不保证文字绝对正确，不能把它当排版软件。
- 保持正文中的人数、身份和关系；没有依据的名字、道具、背景人物、品牌标志和装饰不要补。

三、负面与长度
- negative 只写本画面要排除的短项，例如多余人物、重复肢体、错误文字、watermark、worst quality、bad anatomy、jpeg artifact。
- 不要在 negative 里否定正文已经明确出现的内容；不要把希望出现的主体写进 negative。
- 官方 README 宣称可支持最长约 4K tokens，但没有给出所有前端/版本都适用的硬截断边界；优先完整而紧凑，删除重复形容词。

四、画幅
- 单人、纵向动作或近景通常选 portrait；群像、横向关系、环境叙事或需要左右布局通常选 landscape。
- 先保证主体和关系完整，再决定留白；不要为了填满画面凭空加人或加物。`;

export const DEFAULT_MOSS_THINKING = `输出前只做内部检查，不要把检查过程写进 JSON：
1. 这张图的人数、关系、人物动作与接触点是否和正文逐项对应？
2. 是否写清了主体位置、空间层次、景别、光线、材质、色盘和主要风格？
3. 普通画面是否使用连贯 caption，而不是把旧模型的质量词和标签数量硬套进来？
4. 如果有可见文字，是否逐字保留了原语言、大小写、标点与换行？
5. Are all model-authored visual descriptions in images and characters written in faithful English, while visible text remains verbatim in its original language?
6. 是否混入 NAI 权重语法、NAI Character Prompt、漫画页字段或 XML 标签？
7. negative 是否只排除错误内容，没有否定正面提示词已经写明的事实？
8. 是否输出了可直接使用的 caption 或标签字符串，没有混入尚未接入的 Layout JSON？
全部通过后再输出协议要求的 JSON。`;
