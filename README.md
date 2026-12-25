<div align="center">
  <img src="assets/logo.svg" alt="Flow Studio Logo" width="88" height="88" />
  <h1>Flow Studio for Antigravity</h1>
  <p><strong>基于 Google Antigravity（反重力）的 Flow 插件 —— 网页项目同步与原生 AI 生图精修工坊</strong></p>
  <p>
    <img alt="Platform" src="https://img.shields.io/badge/Platform-Google%20Antigravity%20MCP%20App-60a5fa?style=flat-square" />
    <img alt="Flow Sync" src="https://img.shields.io/badge/Flow%20Web-Chrome%20MV3%20Sync%20Bridge-a78bfa?style=flat-square" />
    <img alt="Models" src="https://img.shields.io/badge/Models-Nano%20Banana%20%2F%20Imagen%204-f472b6?style=flat-square" />
    <img alt="Version" src="https://img.shields.io/badge/Version-1.2.2-64748b?style=flat-square" />
    <img alt="License" src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" />
  </p>
</div>

---

**Flow Studio** 是一款严格遵循 **Google Antigravity（反重力）官方插件与 MCP App（SEP-1865 / `com.google.antigravity/ui`）规范** 开发的 **Flow 生图插件**。它将 **Google Flow 极简画廊创作体验** 直接挂载进反重力左侧插件栏（`global`）与对话侧边栏（`aux_pane`），并通过 **「🌐 Flow 网页项目同步 + ⚡ Gemini API 直连」双模式架构**，既支持 **100% 共享你 `flow.google.com` 网页端积分并自动同步项目生成记录**，也支持通过官方 **Gemini API / 兼容中转** 在插件内完成全自动直出、多轮改图与画笔蒙版局改。

![Flow Studio 主工作台全景（深色曜石 · Flow 网页同步模式）](docs/screenshots/01-studio-main-dark.png)

---

## 核心功能总览

### 1. 反重力原生双入口 & Flow 极简画廊中文工作台
- **左侧栏全屏 + 对话侧边栏双挂载**：同时注册 `global`（Antigravity **左侧列表全屏工作台**）与 `aux_pane`（对话右侧 **`+` 侧边栏**，支持一键「附加到对话上下文」或「发送到当前对话」）。
- **复刻 Flow 极简沉浸式布局**：可折叠左侧「项目空间 & Ingredients 参考素材坞」+ 中央自适应瀑布流画廊 + 底部悬浮毛玻璃提示词胶囊（支持输入 `@` 实时键盘联想引用素材）+ 全中文界面。
- **自适应明暗双主题**：通过 `@modelcontextprotocol/ext-apps` 实时同步反重力宿主主题变量，亦支持手动切换 **深色曜石 / 浅色画廊 / 跟随宿主** 三档外观。
- **CSP 严格沙箱兼容**：单文件自包含 HTML（零外部 CDN），大体积原图采用「列表轻量缩略图 + 分片无损读取」机制，彻底避开 MCP 1 MiB 轨迹载荷上限，并内置沙箱剪贴板复制回退。

---

### 2. 双模式积分口径：Flow 网页项目同步 + Gemini API 可选直连
由于 `flow.google.com` 网页端（`x-frame-options: SAMEORIGIN`）的 Flow Credits 与 Gemini API 额度池相互独立且官方未开放云端项目同步 API，本插件明确拆分为两种互补模式，避免额度混淆：

| 模式 | 适用场景 | 积分与记录归属 | 工作方式 |
| :--- | :--- | :--- | :--- |
| **🌐 Flow 网页同步（默认）** | 想直接花自己 `flow.google.com` 的 Google AI Pro/Ultra 或每日免费积分，并把记录同步进反重力 | **100% 消耗网页端同一个 Flow Credits**，生成记录原生留存在绑定网页项目中 | 配套 **Chrome MV3 本地扩展** 与 `127.0.0.1:47822` 配对桥通信：在插件选好模型/画幅/分辨率/张数并填词 → 扩展自动同步网页设置面板、填入提示词并脉冲高亮「开始生成 →」→ 人工点一下确认后，出图自动去重回流至左侧栏画廊 |
| **⚡ Gemini API 直连（可选）** | 希望完全不碰浏览器、纯插件内零切换批量出图、多轮对话改图与画笔蒙版局改 | 消耗独立 **Gemini API Key / 兼容中转站** 额度 | 后端直连 Gemini 原生 `/v1beta/models/{model}:generateContent` 或 OpenAI 兼容中转接口，支持多 Key 切换、动态拉取模型与 HTTP 代理 |

![Chrome 同步桥配对向导与 Flow 网页项目绑定](docs/screenshots/02-chrome-sync-bridge.png)

#### Chrome 同步桥关键能力（严格合规）
- **绑定指定 Flow 项目**：支持绑定任意 `https://flow.google.com/project/<project-id>` 链接，自动按项目归组并支持多窗口 `leader/follower` 协同。
- **全参数自动对齐网页面板**：自动点开 Flow 的「设置触发器」，同步切换 **图片模式**、**模型系列（Nano Banana 2 / Nano Banana Pro / Nano Banana 3 / Imagen 4）**、**宽高比**、**1K / 2K 分辨率** 与 **x1–x4 生成张数**。
- **脉冲高亮与自动回流**：严格尊重 Google 对「开始生成」按钮的 `isTrusted` 防自动化与人机校验，不绕过、不窃取 Cookie；配齐参数与提示词后唤起标签页并脉冲高亮「开始生成 →」，出图后通过同源/多图床策略自动抓取原图并去重回传（画廊 1.5s 实时增量刷新，同步体上限提升至 `80 MiB` 以承载 8K 原图）。
- **v1.2.0 – v1.2.2 · 网页 8K 高分辨率批量原图下载与内容哈希自愈**：
  - **MCP 工具排队（`flow_download_web_8k`）**：支持在对话中按 `items`（含 `assetId` / `imageId` / `externalId` / `sourceUrl`）或 `imageIds` 批量排队触发 `1K / 2K / 4K / 8K`（默认 `8K`）网页下载，自动继承画廊记录的 `contentHash`，并支持传入 `probeOnly: true` 探测网页 8K 下载控件 DOM 诊断信息。
  - **网页悬浮条「8K 批量」抽屉（Chrome 扩展 v1.2.2）**：新增 `downloads` 权限与页面内 **8K 批量** 面板，支持一键 **探测 8K 按钮**、**测试 1 张 8K**、粘贴或 **导入清单 `.json`** 顺序批量下载、可靠 **停止** 中断后续队列，以及精确拆分 `成功 / 失败 / 已处理` 的实时进度统计。
  - **SHA-256 内容哈希自愈 + 懒加载分页定位**：当 `flow.google.com` 轮换图片签名 URL / Token 时，`FlowStore` 同步自动按内容哈希自愈更新 `externalId` 与 `sourceUrl`，扩展侧支持 URL/Token + `crypto.subtle` SHA-256 内容哈希缓存双通道匹配；自动清理残留 Lightbox 并在 Top-3 滚动容器中支持分页等待与视口就绪确认；`2K`/原图直点快捷下载，`4K / 8K` 自动进入大图预览菜单触发并退出继续下一张；按 `<subDir>/<assetId>__<imageId>.<ext>`（默认子目录 `Flow-8K`）规范落盘并回填画廊 `highResPath` / `highResSize`。
  - **严格安全中止**：批量下载全程检测登录态与人机校验提示，遇到校验立即中止并回传诊断，绝不绕过安全验证。

---

### 3. 完整生图、参考素材 `@Ingredients` 与沉浸式精修舞台
- **多参考图 Ingredients 管理**：支持本地上传、直接拖拽图片到素材坞或底部输入框、或从画廊任意成图一键「设为素材」；按 `角色 / 场景 / 画风 / 道具` 分类管理，输入 `@素材名` 即可实时联想挂载并自动随任务关联。
- **全规格创作参数**：支持 **Nano Banana 2 / Nano Banana Pro / Nano Banana 3 / Nano Banana / Imagen 4** 与自定义模型 ID、10 种全画幅比例（`1:1`、`16:9`、`9:16`、`3:2`、`2:3`、`4:3`、`3:4`、`21:9`、`4:5`、`5:4`）、`1K / 2K / 4K / 8K` 分辨率规格（含网页端 8K 批量下载）、`×1–×4` 批量出图与透明底 PNG 模式。
- **沉浸式精修舞台（原图 / 对比 / 蒙版三合一）**：
  - **无损原图检视**：分片加载完整原图，展示像素尺寸、体积、模型与来源，支持一键 **Remix 参数**、**下载 PNG**、**防覆盖导出到指定工作区目录**、**复制路径/提示词**；
  - **父子版本拖动前后对比**：针对任意改图/蒙版版本开启左右分屏滑块，直观比对修改前后差异，底部提供完整多轮版本演进链；
  - **内置 Canvas 画笔蒙版局改（Inpainting）**：支持画笔/橡皮切换、笔刷大小调节（快捷键 `[` / `]`）、25 步撤销（`⌘Z`）、反选、清空，导出原生分辨率二值蒙版 PNG 提交局部重绘；
  - **多轮对话改图 & 一键高清放大（2K / 4K）**：保留历史编辑链上下文，支持一键无损放大。

![沉浸式精修舞台：内置 Canvas 画笔蒙版局改与多轮版本链](docs/screenshots/03-stage-mask-inpaint.png)

---

### 4. 双协议多账号安全隔离 & 对话工作流接管
- **双协议 + 多 Key 隔离**：主协议走 **Gemini 原生**（支持 `x-goog-api-key` 与 `Authorization: Bearer` 双鉴权头、动态探测 `/v1beta/models`、400 扩展字段自动降级重试），每账号可选切换 **OpenAI Chat 兼容**（`/v1/chat/completions`）或 **OpenAI Images 兼容**（`/v1/images/generations` & `/v1/images/edits`）中转模式，独立配置 Base URL、HTTP(S) 代理与连通性测速。
- **密钥零泄漏设计**：所有 API Key 与同步桥配对 Token 均存放在 `${PLUGIN_DATA}/secrets/`（目录 `0700`、文件 `0600` 权限），永不写入状态 JSON、不入日志、不暴露给模型工具结果，前端仅展示末 4 位脱敏标识。
- **对话工具与全局规则闭环**：向反重力对话 Agent 暴露 `open_flow_studio`、`flow_send_prompt_to_web`、`flow_generate_image`、`register_flow_image`、`flow_download_web_8k` 五个工具，并通过 [rules/AGENTS.md](rules/AGENTS.md) 实现对话生图自动同步登记、网页 8K 批量原图排队下载与插件页统一反馈，彻底告别临时 HTML 看图网页。

![浅色画廊主题与 Gemini API / 中转多账号管理](docs/screenshots/04-light-theme-api-accounts.png)

---

## 架构概览

```mermaid
flowchart LR
  subgraph AGY["Google Antigravity（反重力宿主）"]
    Sidebar["左侧列表 (global) / 对话侧边栏 (aux_pane)"]
    Chat["对话 Agent (受 rules/AGENTS.md 约束)"]
  end

  subgraph Plugin["flow-studio 插件"]
    UI["单文件 MCP App UI (dist/app.html)\n瀑布流画廊 · @Ingredients · Canvas 蒙版 · 对比滑块"]
    Server["MCP Server (dist/server.mjs)\nopen_flow_studio · flow_send_prompt_to_web\nflow_generate_image · flow_download_web_8k"]
    Store["FlowStore (${PLUGIN_DATA})\n状态持久化 · 0600 密钥隔离 · 8K 下载队列"]
    Bridge["本地同步桥 (127.0.0.1:47822)\n256-bit Token · 长轮询生图/8K下载 · 80MiB 回流"]
  end

  subgraph Web["Chrome 真实登录态 (共享网页 Flow 积分)"]
    Ext["Chrome MV3 同步扩展\n参数面板同步 · 提示词填充 · 自动回流画廊"]
    FlowWeb["flow.google.com/project/..."]
  end

  subgraph API["可选 API 通道 (独立额度)"]
    Gemini["Gemini 原生 API / OpenAI 兼容中转\nNano Banana 2/3/Pro · 代理支持"]
  end

  Sidebar <-->|postMessage / ext-apps SDK| UI
  UI <-->|app.callServerTool| Server
  Chat -->|MCP Tools| Server
  Server <--> Store
  Server <--> Bridge
  Bridge <-->|X-Flow-Bridge-Token| Ext
  Ext <-->|DOM / 同源采集| FlowWeb
  Server <-->|可选直连| Gemini
```

---

## 快速安装

### 环境要求
- **Google Antigravity**（支持 MCP Apps）
- **Node.js >= 22.0.0**
- 如使用网页同步模式：本机 **Google Chrome**（已正常登录 `flow.google.com`）

### 1. 一键安装插件到反重力
```bash
git clone https://github.com/AresJimmy25/agy-flow-studio.git agy-flow-studio
cd agy-flow-studio
npm install
npm run install:local
```
安装完成后，在 Antigravity 左侧插件列表中直接点击 **Flow Studio** 即可打开（或刷新 MCP Servers 立即生效）。

### 2. 10 秒启用 Chrome 同步扩展（共享 Flow 网页端积分与记录）
1. 在 Chrome 地址栏打开 `chrome://extensions`，打开右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**（或直接拖入文件夹），选择本仓库内的 `chrome-extension/` 目录。
3. 在 Antigravity 左侧栏打开 **Flow Studio**，点击右上角 **「配对同步桥」**，填入你的 `https://flow.google.com/project/...` 项目链接并点击 **「一键复制完整配对配置」**。
4. 点击 Chrome 工具栏的 **Flow Studio 同步桥** 图标，粘贴配置并点击 **「保存并测试连接」**。
5. 打开你的 Flow 项目页，点右下角悬浮条 **「同步画廊」** 即可同步已有历史记录；之后在插件内选好模型与参数点「✦ 生成」，确认点击网页高亮的 `→` 后成片自动回流。

---

## 常用快捷键

| 快捷键 | 作用 |
| :--- | :--- |
| `⌘ / Ctrl + Enter` | 提交生图或执行当前多轮改图 / 蒙版局改 |
| `@`（输入框内） | 唤起 Ingredients 参考素材实时联想列表（`↑` / `↓` / `Enter` 选中） |
| `[` / `]` | 蒙版局改模式下缩小 / 放大画笔半径 |
| `⌘ / Ctrl + Z` | 蒙版局改模式下撤销上一笔涂抹 |
| `Esc` | 关闭当前弹窗或沉浸式精修舞台 |

---

## 安全与合规边界
- **不绕过站点保护**：不破解 `flow.google.com` 的 `X-Frame-Options: SAMEORIGIN`，不读取或外传浏览器 Cookie，不绕过 Google 登录验证、reCAPTCHA 或 `isTrusted` 防自动化校验。
- **本地回环隔离**：同步桥仅监听 `127.0.0.1`，强校验 `chrome-extension://` Origin 与 256-bit 随机配对 Token（`timingSafeEqual` 恒定时间比对）。
- **零密钥回显**：`open_flow_studio` 等模型可见工具返回值永不包含 `bridge.token` 或明文 API Key；所有敏感凭据以 `0600` 权限落盘于 `${PLUGIN_DATA}/secrets/`。

---

## 开发与自检

```bash
npm run typecheck   # TypeScript 严格类型检查
npm run build       # 构建 dist/server.mjs 与单文件 dist/app.html
npm test            # 运行 MCP App、双协议生图与本地同步桥端到端测试
```

## License

[MIT](LICENSE)
