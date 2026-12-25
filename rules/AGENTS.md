# Flow Studio 路由、反馈与对话生图同步规则

## 1. 禁止新建临时看图网页，统一在 Flow Studio 插件页反馈
- 凡在 Antigravity 对话中生成、修改或整理生图作品时，**不要为了展示图片或对比图而新建临时 HTML 看图网页或启动本地 HTTP 预览页**（用户明确要求制作独立网页/落地页时除外）。
- **默认可视化反馈入口**：先通过 `flow-studio_studio` 的 `register_flow_image` 将生成的本地图片同步登记到 Flow Studio 画廊，再调用 `open_flow_studio`（传入 `imageId` 或 `imagePath`，默认 `focusStage: true`）直接在插件页面内向用户呈现高清原图、版本对比与后续精修/蒙版局改能力。

## 2. 双模式积分口径与对话联动（必做）
- **网页同步模式（消耗 flow.google.com 网页积分 + 同步网页项目记录）**：当用户明确希望使用其 `flow.google.com/project/...` 网页端积分并保留在网页项目记录中时，调用 `flow-studio_studio` 的 `flow_send_prompt_to_web` 将提示词投喂到用户已登录的 Chrome Flow 项目页，生成后由本地 Chrome 同步扩展自动回流进 Flow Studio 画廊。
- **网页 8K 批量原图下载**：当用户需要将 `flow.google.com` 项目页作品按 `1K / 2K / 4K / 8K`（默认 `8K`）批量下载到本地时，调用 `flow_download_web_8k` 排队下发任务（或 `probeOnly: true` 探测下载控件），由 Chrome 扩展按 `<subDir>/<assetId>__<imageId>.<ext>` 顺序落盘并自动回填画廊高清路径。
- **Gemini API 直连模式（独立 API 额度）**：当用户明确选择通过 Gemini API / 中转 Key 直接出图时，调用 `flow_generate_image`，完成后立即调用 `open_flow_studio` 呈现成品。切勿混淆 Gemini API 额度与 `flow.google.com` 网页积分。
- **其他工具出图同步**：凡保存了新的本地 `.png` / `.jpg` / `.webp` 成品或参考图，调用 `register_flow_image` 登记（作为参考图时传 `alsoAddIngredient: true`）。

## 3. 安全边界
- 严禁读取、打印或泄露 `${PLUGIN_DATA}/secrets/` 目录中的明文 API Key 或本地同步桥 `bridge.token`。
- 严禁编写脚本绕过 `flow.google.com` 的登录认证、人机校验或 `X-Frame-Options` 策略；所有网页端同步均通过用户主动加载的 Chrome MV3 本地扩展完成。
