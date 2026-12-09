import type { CSSProperties } from "react";

import voiceAvatarPack from "../assets/voice-avatar-pack-cutout.webp";
import voiceAvatarPackStudio from "../assets/voice-avatar-pack-studio.webp";
import type { AccentTheme, AppTheme, ControlPromptPreset, VoiceAvatar, VoiceAvatarPackId, VoicePreset } from "../app-types";
import type { GlobalLlmSettings } from "../types";

export const VOICE_AVATAR_PACK_URL = voiceAvatarPack;
export const VOICE_AVATAR_STORAGE_KEY = "open-tts-studio.voice-avatars";
export const VOICE_FAVORITES_STORAGE_KEY = "open-tts-studio.voice-favorites";
export const VOICE_AVATAR_COLUMNS = 4;
export const VOICE_AVATAR_ROWS = 6;
export const VOICE_AVATAR_COUNT = VOICE_AVATAR_COLUMNS * VOICE_AVATAR_ROWS;

export const STUDIO_AVATAR_NAMES = [
  "青釉耳机 · 播客女声",
  "琥珀眼镜 · 温润男声",
  "珊瑚贝雷 · 元气少女",
  "曜石墨镜 · 磁性低音",
  "薄荷发夹 · 知性旁白",
  "钴蓝针织 · 活力少年",
  "绯红鸭舌 · 酷飒女主",
  "翠墨耳机 · 深夜电台",
  "丁香圆框 · 温柔学姐",
  "银霜侧分 · 清冷青年",
  "蜜糖渔夫 · 甜美生活",
  "陶红围巾 · 沉稳熟男",
  "莓果双丸 · 绘本女童",
  "晴空护目 · 动画男童",
  "丝带麻花 · 校园少女",
  "滑板耳机 · 热血少年",
  "酒红耳环 · 知性御姐",
  "金丝知性 · 质感大叔",
  "翠玉盘发 · 温婉学者",
  "醇咖络腮 · 浑厚大叔",
  "珍珠银发 · 故事奶奶",
  "格纹爷爷 · 说书爷爷",
  "时尚潮奶 · 酷飒银发",
  "靛蓝宗师 · 仙风老者"
] as const;

export type VoiceAvatarPackMeta = {
  id: VoiceAvatarPackId;
  label: string;
  badge?: string;
  description: string;
  url: string;
  columns: number;
  rows: number;
  count: number;
  names?: readonly string[];
};

export const VOICE_AVATAR_PACKS: readonly VoiceAvatarPackMeta[] = [
  {
    id: "studio",
    label: "时尚潮玩",
    badge: "新",
    description: "24 位全年龄段 3D 时尚潮玩角色（童声 / 少年 / 青年 / 职场 / 银发）",
    url: voiceAvatarPackStudio,
    columns: 4,
    rows: 6,
    count: 24,
    names: STUDIO_AVATAR_NAMES
  },
  {
    id: "classic",
    label: "经典盲盒",
    description: "24 位经典圆脸 Q 版盲盒公仔",
    url: voiceAvatarPack,
    columns: VOICE_AVATAR_COLUMNS,
    rows: VOICE_AVATAR_ROWS,
    count: VOICE_AVATAR_COUNT
  }
];

export function resolveVoiceAvatarPack(packId?: VoiceAvatarPackId): VoiceAvatarPackMeta {
  return VOICE_AVATAR_PACKS.find((pack) => pack.id === packId) ?? VOICE_AVATAR_PACKS[1];
}

export const APP_THEME_STORAGE_KEY = "open-tts-studio.theme";
export const APP_ACCENT_STORAGE_KEY = "open-tts-studio.accent";

export const accentThemeOptions: Array<{ id: AccentTheme; label: string; description: string; preview: string }> = [
  { id: "azure", label: "星海青蓝", description: "品牌同源、通透", preview: "linear-gradient(135deg, #22d3ee, #4f7cff, #8b5cf6)" },
  { id: "emerald", label: "翡翠薄荷", description: "清爽、灵动", preview: "linear-gradient(135deg, #34d399, #10b981, #06b6d4)" },
  { id: "violet", label: "柔雾丁香", description: "柔和、潮酷", preview: "linear-gradient(135deg, #818cf8, #8b5cf6, #ec4899)" },
  { id: "amber", label: "暖阳琥珀", description: "元气、温暖", preview: "linear-gradient(135deg, #fbbf24, #f97316, #f43f5e)" },
  { id: "rose", label: "樱莓甜酷", description: "鲜明、摩登", preview: "linear-gradient(135deg, #fb7185, #ec4899, #8b5cf6)" }
];

const VOICE_AVATAR_AURAS = [
  "rgba(139, 92, 246, 0.24)",
  "rgba(249, 115, 22, 0.24)",
  "rgba(236, 72, 153, 0.22)",
  "rgba(234, 179, 8, 0.24)",
  "rgba(244, 63, 94, 0.22)",
  "rgba(251, 146, 60, 0.24)",
  "rgba(59, 130, 246, 0.24)",
  "rgba(20, 184, 166, 0.24)"
];

const STUDIO_AVATAR_AURAS = [
  "rgba(56, 189, 248, 0.26)",  // 01 青釉耳机
  "rgba(245, 158, 11, 0.24)",  // 02 琥珀眼镜
  "rgba(244, 63, 94, 0.24)",   // 03 珊瑚贝雷
  "rgba(249, 115, 22, 0.24)",  // 04 曜石墨镜
  "rgba(45, 212, 191, 0.24)",  // 05 薄荷发夹
  "rgba(59, 130, 246, 0.26)",  // 06 钴蓝针织
  "rgba(225, 29, 72, 0.24)",   // 07 绯红鸭舌
  "rgba(16, 185, 129, 0.24)",  // 08 翠墨耳机
  "rgba(168, 85, 247, 0.24)",  // 09 丁香圆框
  "rgba(14, 165, 233, 0.24)",  // 10 银霜侧分
  "rgba(234, 179, 8, 0.24)",   // 11 蜜糖渔夫
  "rgba(234, 88, 12, 0.24)",   // 12 陶红围巾
  "rgba(251, 113, 133, 0.26)", // 13 莓果双丸
  "rgba(251, 146, 60, 0.26)",  // 14 晴空护目
  "rgba(56, 189, 248, 0.24)",  // 15 丝带麻花
  "rgba(52, 211, 153, 0.26)",  // 16 滑板耳机
  "rgba(190, 18, 60, 0.24)",   // 17 酒红耳环
  "rgba(217, 119, 6, 0.24)",   // 18 金丝知性
  "rgba(16, 185, 129, 0.24)",  // 19 翠玉盘发
  "rgba(180, 83, 9, 0.24)",    // 20 醇咖络腮
  "rgba(236, 72, 153, 0.22)",  // 21 珍珠银发
  "rgba(22, 163, 74, 0.22)",   // 22 格纹爷爷
  "rgba(249, 115, 22, 0.26)",  // 23 时尚潮奶
  "rgba(99, 102, 241, 0.24)"   // 24 靛蓝宗师
];

export function voiceAvatarAuraFor(voice: VoicePreset | undefined, avatars: Record<string, VoiceAvatar>): string {
  if (!voice) {
    return VOICE_AVATAR_AURAS[0];
  }
  const avatar = voiceAvatarFor(voice, avatars);
  if (avatar.kind === "pack" && avatar.packId === "studio") {
    return STUDIO_AVATAR_AURAS[Math.abs(avatar.index) % STUDIO_AVATAR_AURAS.length];
  }
  const idx = avatar.kind === "pack"
    ? avatar.index
    : Array.from(voice.id).reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return VOICE_AVATAR_AURAS[Math.abs(idx) % VOICE_AVATAR_AURAS.length];
}

export function readVoiceAvatars(): Record<string, VoiceAvatar> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(VOICE_AVATAR_STORAGE_KEY) ?? "{}");
    if (!stored || typeof stored !== "object") return {};
    return Object.fromEntries(Object.entries(stored).filter(([, value]) => {
      if (!value || typeof value !== "object") return false;
      const avatar = value as Partial<VoiceAvatar>;
      if (avatar.kind === "pack") {
        const packId = avatar.packId ?? "classic";
        const pack = VOICE_AVATAR_PACKS.find((item) => item.id === packId);
        return Boolean(pack && Number.isInteger(avatar.index) && Number(avatar.index) >= 0 && Number(avatar.index) < pack.count);
      }
      return avatar.kind === "custom" && typeof avatar.dataUrl === "string" && avatar.dataUrl.startsWith("data:image/");
    })) as Record<string, VoiceAvatar>;
  } catch {
    return {};
  }
}

export function readVoiceFavorites(): string[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(VOICE_FAVORITES_STORAGE_KEY) ?? "[]");
    return Array.isArray(stored)
      ? [...new Set(stored.filter((value): value is string => typeof value === "string" && value.trim().length > 0))]
      : [];
  } catch {
    return [];
  }
}

export function voiceAvatarFor(voice: VoicePreset, avatars: Record<string, VoiceAvatar>): VoiceAvatar {
  const saved = avatars[voice.id];
  if (saved) return saved;
  const total = Array.from(voice.id).reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return { kind: "pack", packId: "classic", index: total % VOICE_AVATAR_COUNT };
}

export function voiceAvatarPackStyle(packId: VoiceAvatarPackId, index: number): CSSProperties {
  const pack = resolveVoiceAvatarPack(packId);
  const safeIndex = Math.max(0, Math.min(pack.count - 1, index));
  const column = safeIndex % pack.columns;
  const row = Math.floor(safeIndex / pack.columns);
  return {
    backgroundImage: `url(${pack.url})`,
    backgroundSize: `${pack.columns * 100}% ${pack.rows * 100}%`,
    backgroundPosition: `${column * (100 / Math.max(1, pack.columns - 1))}% ${row * (100 / Math.max(1, pack.rows - 1))}%`
  };
}

export function voiceAvatarStyle(voice: VoicePreset, avatars: Record<string, VoiceAvatar>): CSSProperties {
  const avatar = voiceAvatarFor(voice, avatars);
  if (avatar.kind === "custom") {
    return { backgroundImage: `url(${avatar.dataUrl})`, backgroundSize: "cover", backgroundPosition: "center" };
  }
  return voiceAvatarPackStyle(avatar.packId ?? "classic", avatar.index);
}

export function readAppTheme(): AppTheme {
  try {
    return window.localStorage.getItem(APP_THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function readAccentTheme(): AccentTheme {
  try {
    const storedAccent = window.localStorage.getItem(APP_ACCENT_STORAGE_KEY);
    return accentThemeOptions.some((option) => option.id === storedAccent) ? storedAccent as AccentTheme : "azure";
  } catch {
    return "azure";
  }
}

export const defaultGlobalLlmSettings: GlobalLlmSettings = {
  enabled: true,
  baseUrl: "",
  model: "",
  apiKey: "",
  systemPrompt: "你是 OpenTTS Studio 的实时中文语音助手。用自然、友好、简洁的口语直接回答。避免 Markdown、标题、列表符号、代码块、表情和括号说明。每次优先一到三句，需要补充时用短句说明；不要复述用户的问题。",
  temperature: 0.7,
  maxTokens: 512
};

export const voxcpm2ParameterHints = {
  cfg: "控制指令的遵从程度。推荐 2.0；低于 1.5 会减弱指令，高于 2.6 可能让音色不稳定。",
  steps: "扩散采样次数。推荐 10；提高步数会更慢，通常不建议超过 16。",
  normalize: "生成前规范化数字、时间等文本。推荐开启；需要保留原始读法时可关闭。",
  denoise: "对参考音频做轻度降噪。推荐关闭；仅在底噪明显时开启，可能损失部分音色细节。"
} as const;

export const breezeTts2ParameterHints = {
  cfg: "Breeze TTS 2 带风格指令时的引导强度。推荐 4.0（范围 1.0–6.0）；纯文本与纯克隆固定为 1.0。"
} as const;

export const indexTts2ParameterHints = {
  temperature: "控制采样随机性。推荐 0.8；降低会更稳定，提高会更有变化，但过高可能出现错字或异常韵律。",
  topP: "只从累计概率最高的一组候选中采样。推荐 0.8；降低更保守，提高会增加表达变化。",
  topK: "每一步最多保留的候选数量。推荐 30；降低更稳定，提高会增加多样性。",
  numBeams: "并行比较的候选序列数量。推荐 3；提高可能更稳定，但会明显增加生成时间和显存开销。",
  repetitionPenalty: "抑制重复音节和循环。推荐 10；过低可能重复，过高可能损伤自然度。",
  maxMelTokens: "单段最多生成的音频 Token。推荐 1500；太小会截断，增大只提高长度上限，不等同于生成步数。"
} as const;

export const voicePresets: VoicePreset[] = [
  {
    id: "custom",
    name: "导入音色",
    subtitle: "导入",
    initials: "自",
    background: "linear-gradient(135deg, #59616c 0%, #c8cfd6 100%)",
    references: []
  }
];

export const INDEXTTS2_EMOTION_PRESETS: ControlPromptPreset[] = [
  { label: "跟随原音", prompt: "" },
  { label: "平静", prompt: "平静" },
  { label: "开心", prompt: "开心" },
  { label: "悲伤", prompt: "悲伤" },
  { label: "愤怒", prompt: "愤怒" },
  { label: "惊喜", prompt: "惊喜" },
  { label: "恐惧", prompt: "恐惧" },
  { label: "低落", prompt: "低落" },
  { label: "厌恶", prompt: "厌恶" }
];

export const VOXCPM2_VOICE_DESIGN_PRESETS: ControlPromptPreset[] = [
  { label: "温柔女声", prompt: "年轻女性，音色清亮温柔，普通话自然，语速适中，亲切且有感染力。" },
  { label: "沉稳男声", prompt: "成年男性，音色低沉浑厚，表达沉稳可信，吐字清晰，语速稍慢。" },
  { label: "活泼少女", prompt: "年轻少女，声音明亮活泼，带自然笑意，语速稍快，情绪轻快。" },
  { label: "知性旁白", prompt: "成熟女性，知性克制，声音温暖，吐字清晰，纪录片旁白风格。" },
  { label: "故事爷爷", prompt: "年长男性，声音温厚慈祥，节奏舒缓，像在安静地讲睡前故事。" },
  { label: "清冷青年", prompt: "年轻男性，音色清冷干净，表达克制，语速自然，带轻微疏离感。" }
];

export const VOXCPM2_CLONE_STYLE_PRESETS: ControlPromptPreset[] = [
  { label: "自然跟随", prompt: "" },
  { label: "温柔平静", prompt: "用温柔、平静的语气表达，语速稍慢，情绪自然克制。" },
  { label: "开心明快", prompt: "用开心、明快的语气表达，带自然笑意，语速稍快。" },
  { label: "严肃坚定", prompt: "用严肃、坚定的语气表达，吐字清晰，停顿有力。" },
  { label: "悲伤克制", prompt: "用悲伤但克制的语气表达，语速稍慢，保留自然停顿。" },
  { label: "轻声耳语", prompt: "用轻柔的耳语感表达，音量较低，语速缓慢，保持自然。" },
  { label: "激昂有力", prompt: "用激昂、有力量的语气表达，节奏明快，重音清晰。" }
];

export const BREEZE_TTS2_VOICE_DESIGN_PRESETS: ControlPromptPreset[] = [
  { label: "清亮女声", prompt: "一位声音清亮温暖的年轻女性，普通话标准，表达自然真诚，语速适中。" },
  { label: "磁性男声", prompt: "一位沉稳有磁性的成年男性，吐字清晰，语速从容，适合播客与知识讲解。" },
  { label: "双语主播", prompt: "A warm, articulate bilingual narrator with calm pacing and crisp pronunciation in English and Mandarin." },
  { label: "温柔故事", prompt: "温柔轻缓的女声，带着淡淡笑意，像在夜晚轻声讲述故事，停顿自然。" },
  { label: "活泼解说", prompt: "年轻有活力的解说音色，情绪明亮有感染力，节奏轻快。" }
];

export const BREEZE_TTS2_DIRECTION_PRESETS: ControlPromptPreset[] = [
  { label: "自然复刻", prompt: "" },
  { label: "温柔放慢", prompt: "放慢语速，用温柔克制的语气表达，保留自然呼吸与停顿。" },
  { label: "明快笑意", prompt: "语气更明快轻松，带一点自然的笑意，节奏稍快。" },
  { label: "沉稳认真", prompt: "语气沉稳笃定，吐字清晰有力，适合正式播报与总结。" },
  { label: "轻声耳语", prompt: "压低音量轻声细语，语速舒缓，亲密克制。" },
  { label: "情绪饱满", prompt: "增强情绪起伏与重音表现力，更有现场感染力。" }
];

export const featureLabels: Record<string, string> = {
  plain_tts: "文本生成",
  streaming: "流式输出",
  voice_design: "音色设计",
  voice_clone: "音色克隆",
  controllable_clone: "可控克隆",
  extreme_clone: "极致克隆",
  emotion_control: "情绪控制",
  duration_control: "语速控制"
};

export const generationPhases = ["连接后端", "加载模型", "推理生成", "整理音频"];
