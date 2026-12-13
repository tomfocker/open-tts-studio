export const DRAMA_ROLE_PALETTE = [
  "#3b82f6", // 蓝 — 旁白/主讲
  "#10b981", // 翠绿 — 角色 A
  "#f59e0b", // 琥珀 — 角色 B
  "#ec4899", // 玫红 — 角色 C
  "#8b5cf6", // 紫罗兰 — 角色 D
  "#06b6d4", // 青 — 角色 E
  "#ef4444", // 朱红 — 角色 F
  "#84cc16" // 橄榄绿 — 角色 G
] as const;

export const DRAMA_GENRE_PRESETS = [
  "悬疑反转",
  "温馨日常",
  "搞笑吐槽",
  "双人播客",
  "古风仙侠",
  "产品情景剧"
] as const;

export type ParsedDramaRole = {
  name: string;
  suggestedEmotion: string;
};

export type ParsedDramaLine = {
  speaker: string;
  emotion: string;
  pauseAfterMs: number;
  text: string;
};

export type ParsedDramaScript = {
  roles: ParsedDramaRole[];
  lines: ParsedDramaLine[];
};

const DRAMA_LINE_REGEX =
  /^\s*(?:[\[【]\s*([^\]】]{1,24})\s*[\]】]|([^\s：:()（）【】\[\]]{1,16}))\s*(?:[（(]([^）)]{1,30})[）)])?\s*[：:]\s*(.+?)\s*$/;

export function pickRoleColor(index: number): string {
  return DRAMA_ROLE_PALETTE[Math.abs(index) % DRAMA_ROLE_PALETTE.length];
}

/**
 * Parse pasted multi-role drama text such as:
 *   [旁白](低沉)：深夜的便利店还亮着暖黄色的灯。
 *   林默（怀疑）：你刚才说，你十年前就见过我？
 *   苏晚：别急着否认，先看看你口袋里的那枚旧硬币。
 */
export function parseDramaScriptText(rawText: string): ParsedDramaScript {
  const normalized = (rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const roleMap = new Map<string, ParsedDramaRole>();
  const lines: ParsedDramaLine[] = [];

  for (const rawRow of normalized.split("\n")) {
    const row = rawRow.trim();
    if (!row) continue;

    const match = DRAMA_LINE_REGEX.exec(row);
    if (match) {
      const speaker = (match[1] || match[2] || "").trim().slice(0, 24);
      const emotion = (match[3] || "").trim().slice(0, 60);
      const text = (match[4] || "").trim();
      if (!speaker || !text) continue;

      if (!roleMap.has(speaker)) {
        roleMap.set(speaker, { name: speaker, suggestedEmotion: emotion });
      }
      lines.push({
        speaker,
        emotion,
        pauseAfterMs: speaker === "旁白" ? 380 : 260,
        text
      });
    } else if (lines.length > 0) {
      // Append continuation line to the previous speaker's dialogue
      const prev = lines[lines.length - 1];
      prev.text = `${prev.text}${/[。！？!?；;，,]$/.test(prev.text) ? "" : "，"}${row}`;
    } else {
      if (!roleMap.has("旁白")) {
        roleMap.set("旁白", { name: "旁白", suggestedEmotion: "" });
      }
      lines.push({
        speaker: "旁白",
        emotion: "",
        pauseAfterMs: 350,
        text: row
      });
    }
  }

  return {
    roles: Array.from(roleMap.values()).slice(0, 16),
    lines
  };
}
