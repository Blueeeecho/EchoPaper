# EchoPaper 翻译与 OCR

在插件的「翻译与 OCR」打开「翻译 API → 接入 API → 添加翻译 API」。推荐服务的申请、额度和配置入口放在一起。已保存的连接仍在左侧。推荐顺序不改变任何阅读设置，也不会自动向新服务发送文本。

## 五个翻译选项

2026-12-29 核验。选项来自 [Bob 服务总览](https://bobtranslate.com/guide/advance/service) 和工作台现有阅读流程。免费模型、字符额度与公开试用的限制不同，以下按接入方式列出，具体权限以个人账号为准。所有五项均有服务端适配，已用模拟请求验证。登录资格、实际余量、线上响应与翻译质量需由实际账号或服务确认。

| 服务与入口 | 免费范围和限制 | EchoPaper 配置 |
| --- | --- | --- |
| [智谱 · 申请密钥](https://bigmodel.cn/usercenter/proj-mgmt/apikeys) | [GLM-4-Flash-250414 免费](https://docs.bigmodel.cn/cn/guide/models/free/glm-4-flash-250414)，账号限流，日总量待核实 | 在个人中心创建[模型标准 API Key](https://docs.bigmodel.cn/cn/guide/start/quick-start)，保留 `glm-4-flash-250414`。个人或团队套餐密钥单独管理。 |
| [硅基流动 · 申请密钥](https://cloud.siliconflow.cn/account/ak) | [Hunyuan-MT-7B 输入和输出免费](https://www.siliconflow.cn/pricing)，账号限流，日总量待核实 | 登录国内站按要求认证，创建[个人 API Key](https://docs.siliconflow.cn/docs/userguide/quickstart)，保留 `tencent/Hunyuan-MT-7B`。 |
| [bilibili 官方说明](https://index-translate.bilibili.com/site/home.html) | [官方公网 API](https://github.com/bilibili/Index-Translate/blob/main/README_zh.md) 目前免费，固定日额度与速率待核实 | 无需密钥，固定使用 `Index-Translate-35B-A3B`。启用前确认待译内容允许发往公网。 |
| [小牛 · 注册和登录](https://niutrans.com/doc-api) | [每天 100 积分](https://niutrans.com/contact-us)，按[文本翻译每积分 2,000 字符](https://niutrans.com/documents/contents/trans_detection)折算约 20 万字符/日。免费用户每秒最多 5 次请求。 | 在控制台的「个人中心」取 APIKEY。当前文本接口无需 APPID。 |
| [火山 · 开通机器翻译](https://console.volcengine.com/translate) | [每月前 200 万字符免费](https://docs.volcengine.com/docs/machine-translation/product-billing?lang=zh)，超出按 49 元/百万字符计费，按日结算 | [实名并开通](https://docs.volcengine.com/docs/machine-translation/36-open-service?lang=zh)，在[密钥管理](https://console.volcengine.com/iam/keymanage/)获取同一对 Access Key ID 和 Secret Access Key。子用户须具备机器翻译权限。[文本接口](https://docs.volcengine.com/docs/machine-translation/text-translation-api?lang=zh)每次至多 5,000 字符，长选区由工作台拆分。 |

1. 选择「快速配置」，按指引填写后保存。bilibili 可以直接保存。「测试连接」仅发送固定句子，也可能消耗服务额度。
2. 点击「加入翻译来源」才会启用并追加到末尾。在「启用与排序」勾选、拖动或用箭头调整后保存。划词会调用每个已启用的来源，全文对照和后台处理分别按所选来源执行。
3. 已有连接点「查看连接」。个人密钥只用于对应服务和地址。更换火山密钥时需同时填写两项。启停、改名或排序无需重填密钥。

其他已支持服务仍在「其他翻译服务与新连接」。旧 MiniMax 来源可从原连接使用「替换旧 MiniMax 来源」，保留原编号、顺序与启用状态。[DeepL Developer](https://support.deepl.com/hc/en-us/articles/360021200939-DeepL-API-plans) 的 100 万字符是一次性试用，旧 API Free 已停止新购。

选区翻译只提交待译文本和必要的语种、模型参数。只有 DeepL 支持显式开启的额外阅读上下文。源码选区会保护常见 LaTeX 命令、引用和公式。翻译失败时不会切换到助手或改写正文。

## OCR API

优先展示百度。下列两个文档引擎继续使用各自的凭据和原有选择。核验日期为 2026-12-29。

- [百度智能云文档解析](https://console.bce.baidu.com/ai-engine/ocr/overview/index?type=6)使用 [Unlimited-OCR](https://cloud.baidu.com/doc/OCR/s/Tmvp8h1l6?tab=guide)。个人或企业实名认证的新用户登录文字识别控制台后可获得[每月 2,000 页测试资源](https://cloud.baidu.com/doc/OCR/s/tlrzzplc1?tab=guide)，超额且已开通后付费时会计费。填写对应应用的 `API Key:Secret Key`，或沿用有 AI 开放能力权限的 IAM API Key。Bob 的「百度 OCR 试用版」为其[内置服务](https://bobtranslate.com/guide/advance/service)，未查到可独立申请的同款接口。通用文字识别标准版按次数计量，额度不适用于此文档接口。
- 已选[飞桨 AI Studio](https://aistudio.baidu.com/account/accessToken)的工作区继续使用原 Access Token 和 [PaddleOCR-VL-1.6](https://ai.baidu.com/ai-doc/AISTUDIO/Mml7n69e7)。[官网免费 API](https://www.paddleocr.ai/latest/index.html)按[每用户每模型每天最多 20,000 页](https://ai.baidu.com/ai-doc/AISTUDIO/Xmjclapam)限制，超出返回 429。

「测试凭据」只查询任务接口，不提交 PDF。阅读器中的剩余页数根据本机使用记录估算，不查询真实余额。额度提醒和已有的自动切换设置不能防止超额收费。

## AI 助手

常用预设为 [MiniMax](https://platform.minimax.cn/docs/guides/quickstart-preparation)、[DeepSeek](https://platform.deepseek.com/api_keys)、[智谱 GLM](https://docs.bigmodel.cn/cn/guide/start/quick-start)。选已有开发者账户即可，无需三家都注册。自定义 Chat Completions 与本地 Ollama 在「自定义与本地服务」。

在「AI 助手 → 接入 API → 添加助手 API」填写密钥、保存并测试；然后到「助手模型与角色」选择默认模型。这里只列助手连接，翻译和 OCR 不会出现在助手模型列表中。

## 本地接口与验收

在 macOS 上，普通阅读进度查询不访问钥匙串。展开处理设置时只检查相应条目是否存在。“已配置”表示存在凭据，服务商是否接受需单独验证。使用 OCR 或翻译时，工作台会静默读取凭据。若钥匙串要求授权，自动任务保留已完成的进度并暂停。

在「设置与模型」里选择对应服务。OCR 使用「测试凭据」，翻译使用「测试连接」。主动测试或写入凭据时系统可能弹出授权窗口。成功后可回到资料库重新开启自动处理。取消授权会保留原有凭据。OCR 凭据测试不上传 PDF，翻译测试会发送固定样例，可能消耗额度。

同步公开源码时排除本机运行目录 `_system/runtime/`、个人工作区及 `workspace/reading-layout/` 下的设置、用量和缓存。保留服务适配代码和示例，发布前在独立的公开副本检查待提交文件，无需清除本机配置。

凭据写入系统凭据存储，公开配置和备份仅含状态。更换 API 地址后为新地址单独配置。程序调用见 [LOCAL_API.md](LOCAL_API.md)。自动化可使用隔离工作区、测试凭据和模拟上游验证配置与分流；真实账户的可用权限须在各自的设置页测试。
