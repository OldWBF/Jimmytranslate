# jimmytranslate

类似沉浸式翻译的插件，可以自定义自己的API Token。然后放到自己的Chrome浏览器里面，做到沉浸式翻译。

**0.2.1 · DeepSeek 英译中。** 在普通桌面 Chrome 的英文网页上点击「译」，按段对照英文和简体中文。再次点击恢复原文。工具栏支持英中对照、仅中文、仅英文三种显示方式。

## 从第一轮升级并翻译第一段

1. 在安装过 jimmytranslate 的 Chrome 打开 `chrome://extensions`。找到 **jimmytranslate** 卡片，点卡片上的圆形箭头「重新加载」，确认版本为 **0.2.1**。如果 Chrome 提示新增官方域名访问权限，按提示启用。刷新已打开的英文网页。
2. 打开 Chrome 工具栏的 jimmytranslate，点「设置」。输入个人 DeepSeek 官方 API Key，点 **保存并使用 DeepSeek**。已开启本地演示的旧配置会在这一步切换为官方翻译。Key 留在当前 Chrome 配置里，保存不产生模型调用。[DeepSeek API Keys](https://platform.deepseek.com/api_keys)
3. 在同一个 Chrome 打开 [Example Domain](https://example.com/)，点右侧「译」。英文下方应出现对应的中文。切换工具栏的「仅中文」，再点球还原。已完成的段落在同一页复用。

首次安装可在 `chrome://extensions` 打开「开发者模式」，点「加载未打包的扩展程序」，选择本项目的 **`extension/`** 文件夹。目录里直接放着 `manifest.json`。个人本地加载无需构建或购买证书。

## 翻译范围

表头默认随正文翻译。在扩展设置打开 **「同时翻译导航、页脚和按钮」**，再回到网页点「译」，可以一并阅读菜单、页脚说明及筛选按钮。

## 请求和费用

扩展后台通过 HTTPS 直连 DeepSeek 官方接口，使用 `deepseek-flash`。点击悬浮球或在菜单主动选用译文显示方式后才发送待译文本。费用由个人 DeepSeek 账户承担。翻译过程中切回原文会停止后续批次并尝试取消在途请求，已送达官方接口的请求可能计费。[DeepSeek 模型与计费](https://api-docs.deepseek.com/quick_start/pricing)

只有可信扩展页面和后台可访问本机凭据。设置显示配置状态，支持替换与清除。网页正文、凭据和译文均不写入项目日志。关闭本地演示可恢复使用已保存的官方 Key。

网络错误、限流、账户余额不足或无效 Key 会在页面给出提示。失败段保持原文。处理提示所指的问题后，使用「重试未完成」继续；变更凭据后回到网页，再点「译」启动新一轮。

## 重放第一轮本地演示

在设置勾选「启用本地演示」，再到固定样例体验六段预置译文。macOS 上可双击项目内的 **启动阅读样例.command**，保持终端打开，访问 [本地样例页](http://127.0.0.1:41735/)。其他系统可在项目根目录执行以下命令。

```sh
python3 -m http.server 41735 --bind 127.0.0.1 --directory tests/fixtures
```

样例在本机分成三批。首批出现后立即还原，第二批迟到不会覆盖原文，第三批不会发送。[第一轮双语截图](output/playwright/bilingual.png) · [第一轮逐批记录](output/playwright/acceptance.json)

## 复跑开发验收

扩展安装无需 Node.js。要复跑测试，请在项目目录执行以下命令。

```sh
npm ci
npx playwright install chromium
npm test
```

自动化使用临时 Chrome 配置和受控接口响应。个人账户的真实译文及费用可按上面的三步自行验收。已有兼容 Chromium 或 Chrome for Testing 时，可设置 `JIMMY_CHROMIUM_PATH` 指向可执行文件。

[产品需求与验收标准](docs/jimmytranslate-需求规格书.md) · [架构设计](docs/jimmytranslate-设计文档.md)
