# 柏宝绘 · A1111/Nightmare 版

把 Nightmare（或任何 A1111 / Forge / reForge）接入柏宝绘出图。

柏宝绘 0.4.29 的「WebUI 渠道」是空壳（面板禁用、入口隐藏、生成器只分派 NAI/ComfyUI），
本仓库把那部分补成真正可用的后端，可以直接填地址出图，其它渠道行为不变。

- 版本：`0.4.29+a1111.5`（基于上游 0.4.29）
- 上游：https://github.com/stilljy-commits/ST-BaiBai-Image
- `auto_update: false` —— 不会被上游自动覆盖

## 安装（酒馆「安装扩展」里填仓库地址）

把本仓库地址填进 酒馆 → 扩展 → 安装扩展 即可，安装后目录名即仓库名 `baibai-a1111`。

- GitHub/Gitee：`https://github.com/<账号>/baibai-a1111.git`
- 本机自建：`http://127.0.0.1:8099/baibai-a1111.git`（用目录里的 `start-git-server.sh` 起 smart HTTP 服务，
  已实测 `git clone` 在 protocol v0/v2 下均可用）

装完重启酒馆 / 刷新，扩展列表出现 **柏宝绘 · A1111/Nightmare**。
**不要与原版柏宝绘同时启用**：两者共用 `extension_settings['baibai_image']` 与同一套图库、楼层标记。

## 配置

1. Nightmare → 设置 → 高级 → API → 打开 **Listen on the local network**，复制 token；先装好并选中模型。
2. 柏宝绘 → 渠道 → **A1111**：
   - 服务地址：`http://127.0.0.1:8820`（A1111/Forge 常见 `7860`）
   - 认证：`用户名:令牌`，例如 `tavern:<token>`；不鉴权的 A1111 留空
   - 传输方式：**酒馆服务端转发 /api/sd**（手机推荐，绕开 WebView 明文与 CORS）/ 页面直连 `/sdapi/v1`
   - 模型、采样器、调度器、步数、CFG、横竖尺寸、正负面词按模型填
3. 点「测试连接」→「使用此渠道出图」。

## 变更

- `+a1111.5`：自定义提示词补 SDXL 三件套（破限词 / 规范 / 思维链），各有一条独立编辑槽；
  顶部加「A1111 读取哪一族提示词」选择栏（跟随面板 / 钉死 Anima / 钉死 SDXL）。
  修复两个下拉关闭后弹回「选一套…」的问题（选择落盘 presetId/sizeId），
  并修掉只读 computed 上绑 v-model 导致的显示不跟随。

- `+a1111.4`：渠道面板新增「底模族」开关（Anima / SDXL）。选 SDXL 后自动 tag 会换成
  SDXL 规范（连贯短句、负面 5~8 词、风格词只一个、主体别贴边），面板也给 SDXL 的
  8 套基础词与 6 档画幅；Anima 族维持原样。两份规范与思维链互不串台。

- `+a1111.3`：新增「A1111 / Anima 规范」+ 思维链（设置 → 自定义提示词），自动 tag 会拿到
  「按剧情取可视事实」与「Anima 不吃 `(tag:1.2)`/`::`/`[]`、NAI 才吃」这两条硬约束；
  渠道面板新增可拉取的基础词套（日漫 / 半写实 / 写实 / 少女 / 萝莉 / 人妻 / 古风 / 写真）
  与 Nightmare 常见画幅（1:1、3:4、2:3、9:16、1:2，一次写竖屏 + 横屏）。

- `+a1111.2`：修 `already rendering`(HTTP 500)。撞上 Nightmare 的渲染锁不再直接失败，改为退避重排
  （最长 4 分钟，撞的是前台出图会提示去 App 停掉）；本客户端多次出图也串行化，不再自己撞自己。
  采样器面板改成真下拉并按「采样器 × 调度器」8×3 给全（WebView 的 datalist 不可靠，
  之前只显示一项就是这个原因），LCM 自动发 Automatic 调度。
- `+a1111.1`：首版，补齐 A1111 渠道。

## 提示词族 vs 底模族

两个开关管的不是同一件事，别指望改一个另一个跟着变：

| | 在哪 | 管什么 |
|---|---|---|
| 底模族 | 渠道面板 | **出图**：尺寸桶、引擎裁切行为、给哪套基础词与画幅 |
| 读取哪一族提示词 | 设置 → 自定义提示词顶部 | **写词**：读哪份破限词 / 规范 / 思维链 |

留「跟随」时切底模即切口径；钉死某一族适合服务端挂着 SDXL 底模却想沿用 Anima 那套词，
或者用同一条对话在两种口径下对比，不必来回改面板。

## 底模族怎么选

Nightmare 默认装的是 Anima 一类的动画底子；换成 SDXL 底模后在渠道面板把「底模族」切到 SDXL。
`/sdapi/v1/sd-models` 只回 id 与标题、没有 family 字段，所以这一步不做自动探测——靠名字猜
（SDXL 常带 xl）会误判动漫微调。

## 已知限制

- 停止只中断酒馆侧等待；对应服务端的 `/interrupt`(A1111) 与 `/cancel`(Nightmare) 不同，需去各自界面真停。
- A1111 兼容层不回传采样步，没有逐步进度。
- 换模型走每次请求的 `override_settings.sd_model_checkpoint`，不依赖服务端 `/progress` 的 `state.job_count`。
- 不支持 Hires fix / ADetailer / LoRA / 图生图（这些需要 Nightmare 原生 `/run`）。

## 从源码构建

```bash
npm i
npx vite build      # 产出 dist/index.js + dist/index.css
```

依赖只有 `vue@3.5.41` 与 `fflate@0.8.3`。构建细节见上游发布包 sourcemap 还原说明（`src/styles/base.css`
与 `release-notes.json` 在上游未随包发布，本仓库已补回）。

## 许可与归属

上游作者：柏柏（stilljy-commits）。本仓库仅做 A1111 渠道的实现补全，其余代码与界面均来自上游 0.4.29，
请遵守上游仓库的授权与使用条款。
