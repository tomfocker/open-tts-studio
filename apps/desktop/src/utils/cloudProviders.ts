export type CloudProviderId =
  | "doubao"
  | "volcengine"
  | "aliyun"
  | "minimax"
  | "openai"
  | "elevenlabs"
  | "azure"
  | "fish";

export type CloudProviderStatus = "ready" | "planned";

export type CloudProviderFieldSpec = {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  hint?: string;
};

export type CloudProviderSpec = {
  id: CloudProviderId;
  name: string;
  shortName: string;
  vendor: string;
  monogram: string;
  accentHue: string;
  status: CloudProviderStatus;
  engineId: string;
  tagline: string;
  pillSub: string;
  description: string;
  authSummary: string;
  endpointPreview: string;
  sampleRate: string;
  formats: string[];
  capabilities: string[];
  plannedSyncTargets: string[];
  configFields: CloudProviderFieldSpec[];
  adapterNotes: string;
};

export const CLOUD_TTS_PROVIDERS: CloudProviderSpec[] = [
  {
    id: "doubao",
    name: "豆包 TTS",
    shortName: "豆包",
    vendor: "字节跳动 · 豆包网页端",
    monogram: "豆",
    accentHue: "linear-gradient(135deg, #3b9ef0 0%, #3d72d6 100%)",
    status: "ready",
    engineId: "doubao-web",
    tagline: "网页通道免密钥 · 多音色语速音调直出",
    pillSub: "网页通道 · 免密钥",
    description: "已完整接入豆包网页端语音通道，支持多账号 Cookie 池加密托管、自动轮换、高自然度中英文音色与 MP3/WAV 无损输出。",
    authSummary: "扫码登录 / 网页窗口登录（DPAPI 加密）",
    endpointPreview: "wss://doubao.com (内建适配层)",
    sampleRate: "24 kHz",
    formats: ["MP3", "WAV"],
    capabilities: ["免 API 密钥", "多账号 Cookie 池", "语速 / 音调调节", "单次与批量共享"],
    plannedSyncTargets: ["单次云端合成", "批量配音 / 小说", "多角色剧情", "云端实时对话"],
    configFields: [],
    adapterNotes: "已通过内建 doubao-web 适配层就绪，可直接在当前页面进行云端合成与账号管理。"
  },
  {
    id: "volcengine",
    name: "火山引擎 V3",
    shortName: "火山 V3",
    vendor: "ByteDance Volcengine",
    monogram: "火",
    accentHue: "linear-gradient(135deg, #4b86f6 0%, #5b5be8 100%)",
    status: "planned",
    engineId: "volcengine-tts-v3",
    tagline: "官方大模型语音合成 API · 多情感与商用高并发",
    pillSub: "大模型语音 · 情感",
    description: "火山引擎官方豆包语音大模型 V3 接口，面向商业稳定调用与高并发批量配音，支持多情感表达、双向流式合成与声音复刻 2.0。",
    authSummary: "AppID + Access Token + Resource ID",
    endpointPreview: "wss://openspeech.bytedance.com/api/v3/tts/bidirection",
    sampleRate: "24 kHz / 48 kHz",
    formats: ["MP3", "WAV", "PCM", "OGG"],
    capabilities: ["官方商用 SLA", "细腻情感标签", "双向流式低延迟", "声音复刻 2.0"],
    plannedSyncTargets: ["单次云端合成", "批量配音队列", "多角色剧情情绪映射", "云端实时对话"],
    configFields: [
      { key: "app_id", label: "App ID", placeholder: "输入火山引擎语音应用 App ID" },
      { key: "access_token", label: "Access Token", placeholder: "输入 Bearer Access Token", secret: true },
      { key: "resource_id", label: "Resource ID", placeholder: "volc.service_type.10029（大模型语音合成）" },
      { key: "cluster", label: "默认模型 / 集群", placeholder: "volcano_tts · seed-tts-2.0" }
    ],
    adapterNotes: "接入后将统一复用后端云端 TTS 适配协议，凭据通过 Windows DPAPI 加密落盘，不写明文。"
  },
  {
    id: "aliyun",
    name: "阿里云 CosyVoice",
    shortName: "CosyVoice",
    vendor: "Alibaba Cloud DashScope",
    monogram: "阿",
    accentHue: "linear-gradient(135deg, #f08a3b 0%, #e1642b 100%)",
    status: "planned",
    engineId: "aliyun-cosyvoice",
    tagline: "通义灵积 DashScope · 自然韵律与指令可控复刻",
    pillSub: "DashScope · 复刻",
    description: "阿里云百炼 / DashScope 托管的 CosyVoice-v2 与 Sambert 语音引擎，支持中英日韩方言混读、指令情感控制及 10 秒云端声音复刻。",
    authSummary: "DashScope API Key",
    endpointPreview: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
    sampleRate: "22.05 kHz / 48 kHz",
    formats: ["MP3", "WAV", "PCM"],
    capabilities: ["CosyVoice v2", "方言与指令控制", "云端声音复刻", "实时 WebSocket 流"],
    plannedSyncTargets: ["单次云端合成", "批量配音队列", "多角色剧情", "云端实时对话"],
    configFields: [
      { key: "api_key", label: "DashScope API Key", placeholder: "sk-xxxxxxxxxxxxxxxxxxxxxxxx", secret: true },
      { key: "model", label: "合成模型", placeholder: "cosyvoice-v2 / cosyvoice-v1" },
      { key: "workspace_id", label: "业务空间 ID（可选）", placeholder: "默认主空间留空即可" },
      { key: "endpoint", label: "接入地域", placeholder: "中国内地（北京） · dashscope.aliyuncs.com" }
    ],
    adapterNotes: "计划支持直接同步用户百炼控制台已复刻的自定义音色 ID 到左侧云端音色库。"
  },
  {
    id: "minimax",
    name: "MiniMax Speech",
    shortName: "MiniMax",
    vendor: "MiniMax 开放平台",
    monogram: "M",
    accentHue: "linear-gradient(135deg, #ec5f78 0%, #c8488c 100%)",
    status: "planned",
    engineId: "minimax-speech-02",
    tagline: "Speech-02 HD · 细腻影视级情绪演绎与多语种",
    pillSub: "Speech-02 · 情绪",
    description: "MiniMax Speech-02 HD / Turbo 高表现力云端语音合成，在中文有声书、影视旁白与细腻情绪切换上表现突出，支持 30+ 语种与音色混合。",
    authSummary: "Group ID + API Key",
    endpointPreview: "https://api.minimax.chat/v1/t2a_v2",
    sampleRate: "32 kHz / 44.1 kHz",
    formats: ["MP3", "WAV", "FLAC"],
    capabilities: ["Speech-02 HD", "7 种情绪直控", "音色混合调配", "长文本异步合成"],
    plannedSyncTargets: ["单次云端合成", "长篇小说批量配音", "多角色剧情"],
    configFields: [
      { key: "group_id", label: "Group ID", placeholder: "输入 MiniMax 账户 Group ID" },
      { key: "api_key", label: "API Key", placeholder: "eyJhbGciOi...", secret: true },
      { key: "model", label: "默认模型", placeholder: "speech-02-hd / speech-02-turbo" },
      { key: "sample_rate", label: "输出采样率", placeholder: "32000 Hz · 128 kbps" }
    ],
    adapterNotes: "接入后将自动把剧情模式的情绪标注（开心/悲伤/愤怒/低语等）映射到 Speech-02 原生 emotion 参数。"
  },
  {
    id: "openai",
    name: "OpenAI TTS",
    shortName: "OpenAI",
    vendor: "OpenAI / 兼容协议",
    monogram: "OA",
    accentHue: "linear-gradient(135deg, #2fb58c 0%, #1e8f75 100%)",
    status: "planned",
    engineId: "openai-tts",
    tagline: "GPT-4o-mini-tts · 自然语言指令驱动语气与自定义 Base URL",
    pillSub: "GPT-4o-mini-tts",
    description: "标准 OpenAI `/v1/audio/speech` 协议接口，支持 `gpt-4o-mini-tts` 自然语言风格指令（instructions），并兼容各类自建与第三方 OpenAI 语音中转网关。",
    authSummary: "API Key + 自定义 Base URL",
    endpointPreview: "https://api.openai.com/v1/audio/speech",
    sampleRate: "24 kHz",
    formats: ["MP3", "WAV", "OPUS", "FLAC"],
    capabilities: ["标准 OpenAI 协议", "自然语言语气指令", "自定义中转网关", "11 个官方预设音色"],
    plannedSyncTargets: ["单次云端合成", "批量配音队列", "多角色剧情"],
    configFields: [
      { key: "base_url", label: "Base URL", placeholder: "https://api.openai.com/v1（支持兼容中转）" },
      { key: "api_key", label: "API Key", placeholder: "sk-proj-xxxxxxxxxxxxxxxx", secret: true },
      { key: "model", label: "语音模型", placeholder: "gpt-4o-mini-tts / tts-1-hd" },
      { key: "instructions", label: "默认语气指令（可选）", placeholder: "例如：语调温暖自然，像播客主持人一样娓娓道来" }
    ],
    adapterNotes: "支持复用或独立于全局 LLM 的 Base URL，满足自建兼容 OpenAI TTS 代理服务的快速接入。"
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    shortName: "ElevenLabs",
    vendor: "ElevenLabs Inc.",
    monogram: "XI",
    accentHue: "linear-gradient(135deg, #636ce8 0%, #4b50c9 100%)",
    status: "planned",
    engineId: "elevenlabs-tts",
    tagline: "Multilingual v2 & Flash v2.5 · 电影级全球拟真人声",
    pillSub: "Flash v2.5 · 全球",
    description: "业界标杆级多语种拟真语音合成，适合出海内容、英文播客、角色配音与极低延迟流式语音生成，支持稳定性与相似度精细微调。",
    authSummary: "xi-api-key",
    endpointPreview: "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}",
    sampleRate: "44.1 kHz",
    formats: ["MP3", "PCM", "ULAW"],
    capabilities: ["Multilingual v2", "Flash v2.5 超低延迟", "Stability / Style 微调", "同步云端 Voice Library"],
    plannedSyncTargets: ["单次云端合成", "出海批量配音", "多角色剧情", "云端实时对话"],
    configFields: [
      { key: "api_key", label: "ElevenLabs API Key", placeholder: "sk_xxxxxxxxxxxxxxxxxxxxxxxx", secret: true },
      { key: "model_id", label: "默认模型", placeholder: "eleven_multilingual_v2 / eleven_flash_v2_5" },
      { key: "output_format", label: "输出规格", placeholder: "mp3_44100_128" },
      { key: "proxy_url", label: "自定义代理（可选）", placeholder: "默认跟随系统代理设置" }
    ],
    adapterNotes: "接入后可拉取你账号下的 My Voices 列表，并在参数栏提供 Stability、Similarity Boost 与 Style 滑块。"
  },
  {
    id: "azure",
    name: "Azure 语音",
    shortName: "Azure",
    vendor: "Microsoft Azure AI Speech",
    monogram: "Az",
    accentHue: "linear-gradient(135deg, #279ce8 0%, #1d74c8 100%)",
    status: "planned",
    engineId: "azure-speech",
    tagline: "微软 Neural Voices · 企业级稳定性与精细 SSML 停顿控制",
    pillSub: "Neural · SSML",
    description: "微软 Azure AI Speech 神经语音服务，内置海量中英多语种 Xiaoxiao / Yunxi 等经典高口碑音色，原生支持 SSML 角色扮演、多音字与停顿精准控制。",
    authSummary: "Speech Key + Region",
    endpointPreview: "https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
    sampleRate: "24 kHz / 48 kHz",
    formats: ["MP3", "WAV", "OGG"],
    capabilities: ["400+ Neural 音色", "完整 SSML 语法", "角色与风格精控", "企业级高可用"],
    plannedSyncTargets: ["单次云端合成", "批量配音队列", "多角色剧情"],
    configFields: [
      { key: "speech_key", label: "Speech Subscription Key", placeholder: "输入 Azure Speech 资源密钥", secret: true },
      { key: "region", label: "服务区域（Region）", placeholder: "eastasia / japaneast / eastus" },
      { key: "output_format", label: "音频格式", placeholder: "audio-48khz-192kbitrate-mono-mp3" },
      { key: "ssml_mode", label: "SSML 增强", placeholder: "自动包裹 prosody / mstts:express-as" }
    ],
    adapterNotes: "接入后支持自动将语速、音调、情绪风格与剧情停顿转换为标准 Azure SSML 报文。"
  },
  {
    id: "fish",
    name: "Fish Audio",
    shortName: "Fish Audio",
    vendor: "Fish Audio Cloud",
    monogram: "FA",
    accentHue: "linear-gradient(135deg, #32b7c7 0%, #2b89a8 100%)",
    status: "planned",
    engineId: "fish-audio",
    tagline: "开放社区音色生态 · 高表现力中文与 ACG 角色配音",
    pillSub: "社区音色 · 克隆",
    description: "Fish Audio 云端 Speech 1.6 / OpenAudio 接口，拥有丰富的社区热门音色与极速零样本克隆能力，特别适合二创、短视频旁白与角色对话。",
    authSummary: "Fish API Key + Reference ID",
    endpointPreview: "https://api.fish.audio/v1/tts",
    sampleRate: "44.1 kHz",
    formats: ["MP3", "WAV", "OPUS"],
    capabilities: ["海量社区音色 ID", "零样本参考克隆", "中英日自然混读", "低成本按字计费"],
    plannedSyncTargets: ["单次云端合成", "批量配音队列", "多角色剧情"],
    configFields: [
      { key: "api_key", label: "Fish Audio API Key", placeholder: "输入 Bearer API Key", secret: true },
      { key: "reference_id", label: "默认音色 Reference ID", placeholder: "可填写社区模型 ID 或自建克隆 ID" },
      { key: "model", label: "引擎版本", placeholder: "speech-1.6 / s1" },
      { key: "latency", label: "延迟偏好", placeholder: "normal / balanced" }
    ],
    adapterNotes: "接入后支持在音色库直接收藏任意 Fish Audio Reference ID 并实时试听。"
  }
];

export const READY_CLOUD_PROVIDERS = CLOUD_TTS_PROVIDERS.filter((provider) => provider.status === "ready");
export const PLANNED_CLOUD_PROVIDERS = CLOUD_TTS_PROVIDERS.filter((provider) => provider.status === "planned");
