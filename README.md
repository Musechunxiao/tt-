# 柏宝绘 · 图片生成后端扩展

为柏宝绘补充 A1111-compatible 与 Metheus Local API 出图，并提供独立的 Metheus MOSS-Image 自动提示词规范。

本版版本：`0.4.35+a1111.18`。基于上游柏宝绘代码并保留 NAI 与 ComfyUI 原有流程。

## 安装与更新

在酒馆扩展安装入口填写用户仓库的 Git 地址。安装后重启酒馆或刷新页面；不要与原版柏宝绘同时启用，因为两者共享设置与图库。

## Metheus Local API / MOSS-Image

1. 在 Metheus App 中开启 Settings → Local picture API。手机同机连接使用 `http://127.0.0.1:8081`，不必打开 LAN；跨设备时才开启 LAN，接口没有认证，不应暴露在不可信网络。
2. 柏宝绘 → 渠道 → A1111-compatible → API 方言选择 **Metheus Local API**，测试连接后启用该渠道。
3. 手机同机推荐「酒馆服务端转发」：由 TT 的 `/api/sd` 原生适配层调用 Metheus `/sdapi/v1/txt2img`，返回 PNG JSON；「页面直连」则调用 Metheus 原生 `POST /generate` SSE，将 RGB 数据在本地封装为 PNG。两种方式发送相同的单图提示词、宽高、步数、种子和可选 LoRA，模型与未下发的采样参数仍由 Metheus App 当前选择。传输方式失败时不会自动切换或重新提交出图。
4. 自动 tag 请求仅在 Metheus 方言下拼入 **MOSS-Image 规范**。普通场景以连贯 caption 为主，标签序列可用但不要求。MOSS 官方还记录了实验性 Layout JSON，但插件自动配图协议目前只输出 caption 或标签字符串，不会生成 Layout。
5. NAI 后端只使用 NAI 自己的提示词规范与协议，绝不会附加 MOSS 规则。普通 A1111-compatible 方言也不附加 MOSS 规范。

Metheus Local API 没有独立负面 conditioning。为保证手写提示词与 Metheus 原生输入一致，柏宝绘默认不把面板或画面的 negative 合入正向 prompt；如果明确勾选面板里的 best-effort 选项，才会将其以 `avoid: …` 文字追加，这不等同真正的负面引导。

兼容性依据是 **Metheus v0.12.1**：两条接口共用同一请求解析与生成流程、同一内容策略，区别在于返回 PNG JSON 或 RGB SSE。TT Android 正式版可能拦截 WebView 直连的明文 HTTP，因此不要强制使用直连，也无需全局放开明文流量。服务端转发需要宿主实现 `/api/sd`；实际设备连通性、其他 Metheus 版本仍需测试。TT 配置了请求代理时，保留 localhost / 127.0.0.1 免代理规则。

已确认并修正的是默认 negative 被拼成 `avoid:` 的请求差异，而不是服务端内容策略。中性提示词的协议/像素对比不能证明用户报告的 NSFW 阻止已复现或消失；本插件不会修改 Metheus 的内容策略。

MOSS 模型指认说明：本插件以 OpenMOSS/MOSS-Image 官方文档作为 Metheus「MOSS」提示词规则的依据。若用户在 Metheus 中使用的模型并非 OpenMOSS/MOSS-Image，需要提供该模型名称或官方文档后再调整规则。

## A1111-compatible

标准 A1111、Forge、reForge 等兼容服务使用其 `/sdapi/v1` 接口。原扩展中的 Nightmare 默认地址为 `http://127.0.0.1:8820`；标准 A1111/Forge 常见地址为 `http://127.0.0.1:7860`，不同服务以自身监听地址为准。可选择酒馆服务端转发或页面直连；认证、模型、采样器、调度器、步数、CFG 和尺寸按服务端支持情况配置。

## 提示词设置

### 正文已有提示词（免副 API）

在 **设置 → 自动生成 tag → 提示词来源** 选择「正文已有提示词（免副 API）」。原有「副模型分析」仍是默认选项；已有设置也继续按原来的模型分析模式运行。

选择正文模式后，让酒馆当前的正文生成模型把完整生图提示词写在剧情正文里，使用柏宝绘现有的 `<bbi_image>...</bbi_image>` 标签。正文生成完成后，柏宝绘只提取其中完整、可渲染的标签并交给现有图片卡片/出图流程：不会再调用副 API，也不会调用酒馆主 API 对正文进行第二次分析；不会翻译或改写剧情正文、补写提示词、自动新建角色档案或补选额外画面。此模式不使用流式 `[img: ...]` 意图标记。标签内容由正文模型提供，插件不会替它翻译；现有解析会按标签协议抽取字段，并规范化普通字段的空白。使用 Metheus/MOSS 时，可让正文模型直接写英文自然语言 caption，例如：

```text
<bbi_image>A person reading a book beside a window, warm morning light, a quiet study, medium shot, soft natural colors.<size>portrait</size></bbi_image>
```

标签约定：外壳必须是无属性的完整 `<bbi_image>...</bbi_image>`，每个提示词一组，不能嵌套同名标签。内部裸文本就是正向提示词；也可用 `<tag>...</tag>` 显式包住正向词。`<nl>...</nl>` 是可选的另一段自然语言正向描述，会与正向提示词一起发送；`<negative>...</negative>` 是可选排除项；`<size>portrait</size>` 或 `<size>landscape</size>` 选择方向，像素尺寸仍由后端设置决定。MOSS 没有独立负面 conditioning，只有启用 Metheus 的 best-effort negative 选项时，`negative` 才会以 `avoid: ...` 文本追加到正向输入；默认不追加。

「自动生成图片」与提示词提取分开控制：关闭时仍保留图片卡片，可在卡片上手动点「生成」；开启时，正文落地后按提取到的标签自动出图。正文里没有完整可用标签时不会另行分析或补图。

设置 → 自定义提示词中可单独编辑：
- NAI 规范与 NAI 思维检查（仅 NAI 后端使用）。
- MOSS-Image 规范与思维检查（仅 Metheus Local API 使用）。
- ComfyUI 的独立规范与思维检查。
- 通用破限词（可自定义）。

所有后端的自动画面描述均要求忠实英文，包括角色外貌、正负面词与自然语言；人名、技术标识及画面中可见的原文保持原样。已有自定义规范不会被覆盖。手写提示词不会被本地强制翻译，首尾空白仍按既有规则裁剪。

旧版 Anima/SDXL 底模族选择、提示词、套词和速度预设已移除；历史旧字段不会再用于自动 tag。

## 开发校验

```bash
npm install
npm run test
npm run build
```

运行 `npm test` 会从当前源码构建离线测试 bundle，并运行 A1111/Metheus API 合约、提示词隔离、设置迁移、图片标签与校验测试；只用本地替身，不请求真实模型。旧 `test/run.mjs` 属忽略的历史测试，不用于发布验证。

## 参考文档

- [OpenMOSS/MOSS-Image README](https://github.com/OpenMOSS/MOSS-Image/blob/a8b4ca1e2b4b6e863fb9ba054addf084fa5a4484/README.md)
- [OpenMOSS/MOSS-Image User Guide](https://github.com/OpenMOSS/MOSS-Image/blob/a8b4ca1e2b4b6e863fb9ba054addf084fa5a4484/USERGUIDE.md)
- [Metheus v0.12.1 Local API implementation](https://github.com/Pixfanthav/Metheus/blob/v0.12.1/app/src/main/java/dev/kroma/open/LocalApi.kt)
- [Android usesCleartextTraffic](https://developer.android.com/guide/topics/manifest/application-element#usesCleartextTraffic)
