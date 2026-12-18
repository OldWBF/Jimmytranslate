# jimmytranslate

**0.5.0 · 可拖动的翻译悬浮球。** 网页上点击「译」可逐段查看英中对照，再点一次可恢复原文。工具栏支持英中对照、仅中文、仅英文三种显示方式。

## 三步安装

1. 下载并解压安装包。把解压出来的文件夹放到一个以后不会移动的位置。安装只需要桌面版 Chrome。[下载 jimmytranslate 0.5.0](https://github.com/OldWBF/Jimmytranslate/releases/download/v0.5.0/jimmytranslate-0.5.0.zip)
2. 在 Chrome 地址栏输入 `chrome://extensions`。打开右上角的「开发者模式」，点「加载未打包的扩展程序」，选择解压后 **直接包含 `manifest.json`** 的 `extension` 文件夹。
3. 从 Chrome 工具栏的拼图菜单打开 **jimmytranslate → 设置**，保存自己的模型配置。刷新英文网页后点右侧「译」。再点一次可恢复原文。

**已安装的用户**可以把新包内 `extension` 的文件更新到原安装目录，再到扩展管理页点「重新加载」。用同一个目录有助于保留原来的浏览器配置和 Key。若使用 Git，也可以下载仓库源码并加载其中的 `extension`。

## 移动或关闭悬浮球

按住橙色「譯」拖到想要的位置，扩展会按网站记住位置。点右上角的「×」可隐藏该网站的悬浮球。需要时，在 Chrome 工具栏打开 jimmytranslate，勾选「显示悬浮球」。已显示的译文可继续阅读，也可以在工具栏切回原文。

## 配置与切换模型

1. 打开扩展「设置」，在「模型配置」中选择 OpenAI、DeepSeek 或智谱 GLM。已有 DeepSeek Key 可直接用在迁移的 DeepSeek 配置。
2. 选择官方预设或填写模型 ID、Base URL 和该服务的 API Key。可以为同一家服务商添加多份配置。
3. 点击「测试连接」可用固定英文样句验证地址、模型和凭据，服务商可能为此计费。保存后，在工具栏从「翻译模型」切换配置。
4. 从「翻译专家」独立选择行业规则，返回网页点击「译」。

| 服务商 | 默认 Base URL | 模型预设 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-5.4-mini`、`gpt-6.2-sol`、`gpt-6.2-astra` |
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`、`deepseek-v4-pro` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-5.3-flash`、`glm-5.3`、`glm-5.4` |

可以填写支持 Chat Completions 的 HTTPS 中转站地址和该站分配的模型 ID。Chrome 会要求授权对应的域名。更换地址到不同域名时，为新地址填写对应的 Key。真实可用的模型受服务商权限、地区和账户配额影响。

## 行业专家

从工具栏的「翻译专家」选择通用、网络安全、加密货币或航天科技，然后返回网页点「译」。切换模型或专家会清除页面上的旧译文。专家模式会把当前批次命中的术语和少量相关网页原文一起发给所选模型。行业规则帮助模型判断词表之外的译法。

在扩展设置的「自定义翻译专家」可选择一个基础词库，并用每行「英文 = 中文」填写自己的译法。同一术语优先使用你的译法。[内置词表与资料来源](docs/expert-glossaries.md)

## 翻译范围

表头默认随正文翻译。在扩展设置打开 **「同时翻译导航、页脚和按钮」**，再回到网页点「译」，可以一并阅读菜单、页脚说明及筛选按钮。

## 请求和费用

扩展后台通过 HTTPS 向当前配置显示的域名发送翻译请求。点击悬浮球或在菜单主动选用译文显示方式后才发送网页文本。费用记在该配置对应的服务账户。翻译过程中切回原文会停止后续批次并尝试取消在途请求，已送达官方接口的请求可能计费。[DeepSeek 模型与计费](https://api-docs.deepseek.com/quick_start/pricing)

只有可信扩展页面和后台可访问本机凭据。设置显示配置状态，支持替换与清除。网页正文、凭据和译文均不写入项目日志。关闭本地演示可恢复使用已保存的模型配置。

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
