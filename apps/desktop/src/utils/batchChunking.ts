export type BatchSplitPreset =
  | "paragraph_balanced"
  | "paragraph_long"
  | "paragraph_strict"
  | "subtitle_lines";

export type BatchSplitOptions = {
  preset: BatchSplitPreset;
  isCloud?: boolean;
  fileName?: string;
};

export type ParagraphLengthAssessment = {
  chars: number;
  status: "short" | "ideal" | "long";
  label: string;
};

const CLOSING_PUNCT = /^[”’」』）】》"')\]]+/;
const STRONG_END = /[。！？!?…]/;
const MEDIUM_END = /[；;]/;
const SOFT_END = /[，,、：:]/;
const HAS_ENDING_PUNCT = /[。！？!?；;…，,、：:"'”’」』）】》]$/;

function getPresetTargets(preset: BatchSplitPreset, isCloud: boolean): {
  minMergeChars: number;
  targetChars: number;
  maxChars: number;
  minTailChars: number;
} {
  if (preset === "paragraph_long") {
    return isCloud
      ? { minMergeChars: 120, targetChars: 440, maxChars: 620, minTailChars: 70 }
      : { minMergeChars: 90, targetChars: 340, maxChars: 440, minTailChars: 60 };
  }
  if (preset === "paragraph_strict") {
    return isCloud
      ? { minMergeChars: 0, targetChars: 420, maxChars: 600, minTailChars: 65 }
      : { minMergeChars: 0, targetChars: 280, maxChars: 380, minTailChars: 55 };
  }
  // Default: paragraph_balanced — cohesive multi-sentence paragraphs, never choppy single sentences
  return isCloud
    ? { minMergeChars: 90, targetChars: 320, maxChars: 480, minTailChars: 60 }
    : { minMergeChars: 75, targetChars: 240, maxChars: 330, minTailChars: 50 };
}

function joinClausesNaturally(left: string, right: string): string {
  const a = left.trim();
  const b = right.trim();
  if (!a) return b;
  if (!b) return a;
  if (HAS_ENDING_PUNCT.test(a)) {
    const endsAscii = /[A-Za-z0-9]$/.test(a);
    const startsAscii = /^[A-Za-z0-9]/.test(b);
    return endsAscii && startsAscii ? `${a} ${b}` : `${a}${b}`;
  }
  const isChinese = /[\u4e00-\u9fff]$/.test(a) || /^[\u4e00-\u9fff]/.test(b);
  return isChinese ? `${a}，${b}` : `${a} ${b}`;
}

function extendPastClosingQuotes(text: string, splitIdx: number): number {
  const tail = text.slice(splitIdx);
  const match = CLOSING_PUNCT.exec(tail);
  return match ? splitIdx + match[0].length : splitIdx;
}

function findBalancedSplitIndex(text: string, ideal: number, minIdx: number, maxIdx: number): number {
  const lo = Math.max(1, Math.min(minIdx, text.length - 1));
  const hi = Math.max(lo, Math.min(maxIdx, text.length - 1));

  // Search outward from `ideal` in priority tiers so paragraphs split cleanly at real sentence boundaries
  const tiers: Array<(ch: string) => boolean> = [
    (ch) => STRONG_END.test(ch),
    (ch) => MEDIUM_END.test(ch),
    (ch) => SOFT_END.test(ch),
    (ch) => /\s/.test(ch)
  ];

  for (const predicate of tiers) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = lo; i <= hi; i += 1) {
      if (predicate(text[i - 1])) {
        const candidate = extendPastClosingQuotes(text, i);
        if (candidate >= text.length) continue;
        const dist = Math.abs(candidate - ideal);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = candidate;
        }
      }
    }
    if (bestIdx > 0) {
      return bestIdx;
    }
  }
  return Math.min(text.length - 1, Math.max(lo, Math.min(ideal, hi)));
}

/**
 * Split an overlong paragraph into balanced, sentence-complete chunks with zero tiny orphan tails.
 */
export function splitLongParagraphBalanced(
  paragraph: string,
  targetChars: number,
  maxChars: number,
  minTailChars = 50
): string[] {
  const clean = paragraph.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const totalChunks = Math.max(2, Math.ceil(clean.length / Math.max(80, targetChars)));
  const result: string[] = [];
  let rest = clean;
  let remainingChunks = totalChunks;

  while (rest.length > maxChars && remainingChunks > 1) {
    const ideal = Math.round(rest.length / remainingChunks);
    const minIdx = Math.max(Math.floor(ideal * 0.55), minTailChars);
    const maxIdx = Math.min(maxChars, Math.ceil(ideal * 1.32));
    const cut = findBalancedSplitIndex(rest, ideal, minIdx, maxIdx);
    const head = rest.slice(0, cut).trim();
    const tail = rest.slice(cut).trim();
    if (!head || !tail) break;
    result.push(head);
    rest = tail;
    remainingChunks -= 1;
  }

  if (rest) {
    // Anti-orphan guard: pull tiny tail into previous paragraph if within comfortable margin
    if (
      result.length > 0 &&
      rest.length < minTailChars &&
      result[result.length - 1].length + rest.length <= Math.round(maxChars * 1.2)
    ) {
      result[result.length - 1] = `${result[result.length - 1]}${rest}`;
    } else if (rest.length > maxChars) {
      // Safety net for ultra-long runs without punctuation
      let cursor = rest;
      while (cursor.length > maxChars) {
        const cut = findBalancedSplitIndex(cursor, targetChars, Math.floor(targetChars * 0.6), maxChars);
        result.push(cursor.slice(0, cut).trim());
        cursor = cursor.slice(cut).trim();
      }
      if (cursor) result.push(cursor);
    } else {
      result.push(rest);
    }
  }

  return result.filter(Boolean);
}

/**
 * Extract clean text lines from raw TXT or SRT/VTT subtitle input.
 */
function stripSubtitleMetadata(source: string, fileName = ""): { isSubtitle: boolean; blocks: string[] } {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return { isSubtitle: false, blocks: [] };
  const isSubtitle =
    /\.(srt|vtt)$/i.test(fileName) || /\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(normalized);
  if (isSubtitle) {
    const cues = normalized
      .split(/\n\s*\n+/)
      .map((block) =>
        block
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !/^\d+$/.test(line) && !/-->/.test(line) && !/^WEBVTT/i.test(line))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean);
    return { isSubtitle: true, blocks: cues };
  }
  return { isSubtitle: false, blocks: [] };
}

/**
 * Paragraph-first continuous splitter:
 * - Keeps multi-sentence paragraphs intact instead of chopping sentence-by-sentence.
 * - Coalesces choppy short single-newline lines / SRT cues into fluent paragraphs.
 * - Splits only overlong paragraphs cleanly at balanced sentence boundaries.
 */
export function splitTextIntoContinuousParagraphs(source: string, options: BatchSplitOptions): string[] {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const isCloud = Boolean(options.isCloud);
  const { minMergeChars, targetChars, maxChars, minTailChars } = getPresetTargets(options.preset, isCloud);
  const subtitle = stripSubtitleMetadata(normalized, options.fileName);

  if (options.preset === "subtitle_lines") {
    const rawLines = subtitle.isSubtitle
      ? subtitle.blocks
      : normalized
          .split(/\n+/)
          .map((line) => line.trim())
          .filter(Boolean);
    return rawLines.slice(0, 500);
  }

  // Build initial paragraph units
  let paragraphs: string[] = [];
  if (subtitle.isSubtitle) {
    // Coalesce choppy SRT/VTT lines into smooth natural paragraphs for natural prosody
    let buffer = "";
    for (const cue of subtitle.blocks) {
      if (!buffer) {
        buffer = cue;
        continue;
      }
      const combined = joinClausesNaturally(buffer, cue);
      const bufferEndsSentence = STRONG_END.test(buffer.slice(-1)) || /[”’」』]$/.test(buffer);
      if (combined.length > targetChars && buffer.length >= minMergeChars && bufferEndsSentence) {
        paragraphs.push(buffer);
        buffer = cue;
      } else if (combined.length > maxChars) {
        paragraphs.push(buffer);
        buffer = cue;
      } else {
        buffer = combined;
      }
    }
    if (buffer) paragraphs.push(buffer);
  } else {
    const hasBlankLineBreaks = /\n\s*\n/.test(normalized);
    if (hasBlankLineBreaks) {
      // Blank-line separated blocks: join soft-wrapped lines inside each block into one paragraph
      const rawBlocks = normalized.split(/\n\s*\n+/);
      for (const block of rawBlocks) {
        const lines = block
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) continue;
        let para = lines[0];
        for (let i = 1; i < lines.length; i += 1) {
          para = joinClausesNaturally(para, lines[i]);
        }
        paragraphs.push(para);
      }
    } else {
      // Single-newline text: keep full paragraphs intact, coalesce consecutive short lines
      const lines = normalized
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

      if (options.preset === "paragraph_strict") {
        paragraphs = lines;
      } else {
        let buffer = "";
        for (const line of lines) {
          if (!buffer) {
            buffer = line;
            continue;
          }
          // If both buffer and line are short lines (or buffer hasn't reached minMergeChars), merge smoothly
          const shouldMergeShort =
            buffer.length < minMergeChars && buffer.length + line.length + 1 <= maxChars;
          const bothVeryShort =
            buffer.length < targetChars &&
            line.length < minMergeChars &&
            buffer.length + line.length + 1 <= targetChars;

          if (shouldMergeShort || bothVeryShort) {
            buffer = joinClausesNaturally(buffer, line);
          } else {
            paragraphs.push(buffer);
            buffer = line;
          }
        }
        if (buffer) paragraphs.push(buffer);
      }
    }
  }

  // Split any overlong paragraph into balanced, sentence-aligned chunks
  const finalChunks: string[] = [];
  for (const para of paragraphs) {
    const chunks = splitLongParagraphBalanced(para, targetChars, maxChars, minTailChars);
    finalChunks.push(...chunks);
  }

  // Final anti-orphan sweep for paragraph_balanced / paragraph_long: merge tiny standalone fragments (< 28 chars)
  if (options.preset !== "paragraph_strict" && finalChunks.length > 1) {
    const coalesced: string[] = [];
    for (const chunk of finalChunks) {
      if (
        coalesced.length > 0 &&
        chunk.length < 28 &&
        coalesced[coalesced.length - 1].length + chunk.length + 1 <= Math.round(maxChars * 1.15)
      ) {
        coalesced[coalesced.length - 1] = joinClausesNaturally(coalesced[coalesced.length - 1], chunk);
      } else {
        coalesced.push(chunk);
      }
    }
    return coalesced.slice(0, 500);
  }

  return finalChunks.slice(0, 500);
}

/**
 * Split one paragraph cleanly into two balanced halves at the nearest sentence boundary.
 */
export function splitParagraphAtBestBoundary(text: string): [string, string] | null {
  const clean = text.trim();
  if (clean.length < 16) return null;
  const ideal = Math.floor(clean.length / 2);
  const cut = findBalancedSplitIndex(
    clean,
    ideal,
    Math.max(6, Math.floor(clean.length * 0.25)),
    Math.min(clean.length - 6, Math.ceil(clean.length * 0.75))
  );
  const first = clean.slice(0, cut).trim();
  const second = clean.slice(cut).trim();
  if (!first || !second) return null;
  return [first, second];
}

export function assessParagraphLength(text: string, isCloud: boolean): ParagraphLengthAssessment {
  const chars = text.trim().length;
  const maxSafe = isCloud ? 520 : 350;
  const minIdeal = 40;
  if (chars === 0) {
    return { chars: 0, status: "short", label: "空段落" };
  }
  if (chars < minIdeal) {
    return { chars, status: "short", label: "偏短 · 可合并保持语感" };
  }
  if (chars > maxSafe) {
    return { chars, status: "long", label: "偏长 · 建议居中拆分" };
  }
  return { chars, status: "ideal", label: "段落适中" };
}

export function estimateParagraphSeconds(text: string): number {
  const clean = text.replace(/\s+/g, "").trim();
  if (!clean) return 0;
  return Math.max(1, Math.round(clean.length / 4.2));
}
