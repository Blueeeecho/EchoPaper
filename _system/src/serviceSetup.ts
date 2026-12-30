import {MINIMAX_FLASH_MODEL,type TranslationServiceKind} from '../shared/model-providers';
import {TRANSLATION_SERVICES_REVIEWED,translationServicePreset,type TranslationServicePreset} from '../shared/translation-services';

export type ServiceAllowance=Pick<TranslationServicePreset,'quota'|'conditions'|'url'>;
export const serviceReviewDate=TRANSLATION_SERVICES_REVIEWED;

export interface ServiceSetup {
 label:string;
 summary:string;
 badge?:string;
 account?:string;
 accountLabel?:string;
 credentialsPage?:string;
 allowance?:ServiceAllowance;
 docs?:string;
 steps:string[];
}

export const assistantSetups={
 minimax:{label:'MiniMax',badge:'推荐 · 已有国内账号',summary:'内置常用模型与国内 API 地址。',account:'https://platform.minimax.cn/console/keys',docs:'https://platform.minimax.cn/docs/guides/quickstart-preparation',steps:['登录 MiniMax 开放平台。按量账户在「接口密钥」创建 Key；M Plan 用户在「订阅管理」复制订阅 Key。','粘贴对应的 Key。有国际站账户时，使用同站 Key 和 https://api.minimax.io/v1；模型须在你的套餐中可用。']},
 deepseek:{label:'DeepSeek',summary:'预填 DeepSeek 官方 API 与 deepseek-flash。',account:'https://platform.deepseek.com/api_keys',docs:'https://api-docs.deepseek.com/',steps:['注册或登录 DeepSeek 开放平台，在「API Keys」新建密钥。','粘贴 Key，保留预填的官方地址；使用前在开放平台查看 API 余额。']},
 zhipu:{label:'智谱 · GLM',summary:'预填智谱开放平台 API 与 GLM-4.7-Flash。',account:'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',docs:'https://docs.bigmodel.cn/cn/guide/start/quick-start',steps:['注册或登录智谱开放平台，在个人中心创建模型标准 API Key。','粘贴 Key。若使用 Coding Plan，请同时换成该套餐的 Key 和官方专属端点。']},
 compatible:{label:'自定义 Chat Completions',summary:'接入你已有的兼容模型服务。',steps:['在供应商的开发者平台申请 API Key，复制 Chat Completions 的 Base URL 和模型 ID。','填入地址和 Key，保存后读取模型列表或手动添加模型。上下文窗口和工具调用能力按供应商文档设置。']},
 local:{label:'本地 Ollama',badge:'不需要云端密钥',summary:'连接已运行的本机 Ollama 与本地模型。',docs:'https://docs.ollama.com/api/openai-compatibility',steps:['按 Ollama 官方文档安装并启动服务，下载并运行本地模型。','使用预填的本机地址，无需填 Key；保存后点「读取模型」。']},
} satisfies Record<string,ServiceSetup>;
export type AssistantPreset=keyof typeof assistantSetups;
export const recommendedAssistantPresets=['minimax','deepseek','zhipu'] as const;
// Display order only. Enabling a saved source always requires an explicit action.
export const recommendedTranslationPresets=['zhipu-translate','siliconflow-translate','bilibili-translate','niutrans','volcengine-translate'] as const satisfies readonly TranslationServiceKind[];

export const translationSetups:Record<TranslationServiceKind,ServiceSetup>={
 'bilibili-translate':{
  label:'bilibili 翻译',summary:'免注册，直接接入官方公网服务。',allowance:translationServicePreset('bilibili-translate'),
  docs:translationServicePreset('bilibili-translate')!.docs,
  steps:['无需注册或提供密钥，已选定 Index-Translate-35B-A3B。','保存后点「加入翻译来源」。启用后，该接口会收到你提交的待译文本，请勿发送保密资料。']
 },
 'volcengine-translate':{
  label:'火山翻译',summary:'文本翻译，按月统计字符用量。',allowance:translationServicePreset('volcengine-translate'),
  account:'https://console.volcengine.com/translate',accountLabel:'开通机器翻译',credentialsPage:'https://console.volcengine.com/iam/keymanage/',
  docs:'https://docs.volcengine.com/docs/machine-translation/46-get-the-key?lang=zh',
  steps:['登录火山引擎，完成实名认证并开通「机器翻译」。如使用子用户，确认该用户有文本翻译权限。','在「密钥管理」获取同一对 Access Key ID 和 Secret Access Key，分别填入下方。两项一起保存或更换。']
 },
 niutrans:{label:'小牛翻译',summary:'按字符计量，适合估算每天的翻译用量。',account:'https://niutrans.com/doc-api',accountLabel:'注册并获取 APIKEY',docs:translationServicePreset('niutrans')!.docs,allowance:translationServicePreset('niutrans'),steps:['登录小牛翻译云平台，进入控制台的「个人中心」。','在下方填入 APIKEY，保留预填地址。此接口无需 APPID。']},
 deepl:{label:'DeepL',summary:'支持阅读上下文。Developer 提供一次性试用。',account:'https://www.deepl.com/en/pro#api',docs:'https://developers.deepl.com/docs/getting-started/auth',allowance:translationServicePreset('deepl'),steps:['使用 DeepL API 账户登录，在「API Keys」创建或复制密钥。旧 API Free 已停止新购。','按控制台显示的方案核对 API 地址。旧 Free 保留 api-free.deepl.com，付费 Pro 使用 https://api.deepl.com/v2。']},
 'baidu-translate':{label:'百度翻译',summary:'接入百度翻译开放平台的通用文本翻译。',account:'https://fanyi-api.baidu.com/product/111',allowance:translationServicePreset('baidu-translate'),docs:'https://fanyi-api.baidu.com/product/113',steps:['登录百度翻译开放平台，按页面要求认证，开通「通用文本翻译 API」。','从翻译控制台复制 APP ID 和密钥，分别填入对应字段。不要填百度智能云 OCR 凭据。']},
 'microsoft-translator':{label:'Microsoft 翻译',summary:'适合已有 Azure 订阅的用户。',account:'https://portal.azure.com/',allowance:translationServicePreset('microsoft-translator'),docs:'https://learn.microsoft.com/azure/ai-services/translator/how-to/create-translator-resource',steps:['登录 Azure，在订阅内创建 Translator 资源，核对所选定价层。','在资源的「密钥和终结点」复制订阅密钥与区域；区域资源要填写 Region。']},
 'qwen-mt':{label:'通义千问 · Qwen-MT',summary:'百炼的专用翻译模型，可选择 Flash、Plus 或 Lite。',account:'https://bailian.console.aliyun.com/',docs:'https://help.aliyun.com/zh/model-studio/machine-translation',steps:['登录阿里云百炼，开通模型服务，创建业务空间所用的 API Key。','填写同地域、同业务空间的兼容模式 Base URL 和 Key；地址末尾不要加 /chat/completions。']},
 'siliconflow-translate':{label:'硅基流动 · 混元翻译',summary:'专用翻译模型，适合中英文互译。',account:'https://cloud.siliconflow.cn/account/ak',accountLabel:'申请硅基流动密钥',docs:translationServicePreset('siliconflow-translate')!.docs,allowance:translationServicePreset('siliconflow-translate'),steps:['登录硅基流动中国站，按平台要求完成认证，在「API 密钥」新建密钥。','填入同站点的密钥，保留预填的模型 ID 和地址。']},
 'zhipu-translate':{label:'智谱 · GLM 翻译',summary:'适合论文段落和划词翻译。',account:assistantSetups.zhipu.account,accountLabel:'申请智谱标准密钥',docs:translationServicePreset('zhipu-translate')!.docs,allowance:translationServicePreset('zhipu-translate'),steps:['在智谱开放平台登录，进入「API Keys」，创建模型标准 API Key。个人或团队套餐密钥与标准密钥分开管理。','粘贴密钥，核对模型 ID 和标准 API 地址。']},
 'minimax-translate':{label:'MiniMax · 翻译',summary:`沿用现有的 ${MINIMAX_FLASH_MODEL}，单独配置翻译连接。`,account:assistantSetups.minimax.account,docs:'https://platform.minimax.cn/docs/api-reference/text-openai-api',steps:['可登录已有 MiniMax 开放平台账号。按量账户可为翻译创建单独的接口 Key；使用 M Plan 时在「订阅管理」核对可用模型和对应 Key。','将 Key 填在此处，平台不会从助手读取。国内与国际站的 Key 应与各自的 API 地址匹配。','保存并测试后，如出现「替换旧 MiniMax 来源」，点击即可保留原顺序。']},
};

export const ocrSetups={
 'unlimited-ocr':{
  label:'百度智能云 · Unlimited-OCR',badge:'优先推荐',summary:'提取 PDF 文字、表格和版面。',account:'https://console.bce.baidu.com/ai-engine/ocr/overview/index?type=6',accountLabel:'开通百度文档解析',
  docs:'https://cloud.baidu.com/doc/OCR/s/Tmvp8h1l6?tab=guide',
  allowance:{quota:'2,000 页 / 月',conditions:'个人或企业实名认证的新用户登录文字识别控制台后自动获得免费测试资源。仅限 Unlimited-OCR 文档解析，开通后付费后超额会计费。',url:'https://cloud.baidu.com/doc/OCR/s/tlrzzplc1?tab=guide'},
  steps:['完成实名认证并登录百度智能云文字识别控制台，选择「文档解析（Unlimited-OCR）」，核对免费测试资源。','填入对应应用的 API Key:Secret Key，用英文冒号分隔。已有 AI 开放能力权限的 IAM API Key 也可单独填写。'],
  keyLabel:'百度智能云 OCR 密钥',placeholder:'IAM API Key 或 API Key:Secret Key'
 },
 'aistudio-vl':{
  label:'PaddleOCR · AI Studio',summary:'适合批量解析多页论文。',account:'https://aistudio.baidu.com/account/accessToken',accountLabel:'获取飞桨访问令牌',
  docs:'https://ai.baidu.com/ai-doc/AISTUDIO/Mml7n69e7',
  allowance:{quota:'20,000 页 / 日',conditions:'飞桨官网免费 API 按用户、按模型计，每日达到上限后返回 429。EchoPaper 使用 PaddleOCR-VL-1.6，单份 PDF 最多解析 500 页。',url:'https://ai.baidu.com/ai-doc/AISTUDIO/Xmjclapam'},
  steps:['登录飞桨 AI Studio，在「账户设置 → 访问令牌」获取可调用服务 API 的 Access Token。','只填访问令牌。百度智能云应用密钥、百度翻译 APP ID 均不能用于这个接口。'],
  keyLabel:'AI Studio Access Token',placeholder:'粘贴 PaddleOCR 的 Access Token'
 },
} satisfies Record<string,ServiceSetup&{keyLabel:string;placeholder:string}>;
export type OcrEngineId=keyof typeof ocrSetups;
export function isOcrEngineId(value:unknown):value is OcrEngineId{
 return typeof value==='string'&&Object.hasOwn(ocrSetups,value);
}
