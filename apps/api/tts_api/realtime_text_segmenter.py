"""Streaming text segmenter, thinking-tag stripper, and speech sanitizer for realtime TTS.

Base segmenter adapted from maomao-2001/Whispera (Apache-2.0, see THIRD_PARTY_NOTICES.md),
extended with:
- Two-stage adaptive chunking (aggressive short first clause for minimal TTFA,
  followed by natural longer sentences for smooth conversational prosody).
- Streaming ``<think>...</think>`` / ``<thought>...</thought>`` stripper so reasoning
  LLMs (e.g., Qwen3, DeepSeek-R1) never read internal chains of thought aloud.
- Speech text cleanup preserving Breeze TTS 2 paralinguistic cues when enabled.
"""

from __future__ import annotations

import re


_MARKDOWN_DECORATION_RE = re.compile(r"[*`#~_>|]+")
_BULLET_PREFIX_RE = re.compile(r"(?m)^\s*(?:[-•·]|\d+[.)、])\s+")
_URL_RE = re.compile(r"https?://\S+")
_MULTISPACE_RE = re.compile(r"\s+")
_BREEZE_VOCAL_TAG_RE = re.compile(r"(\[(?:笑|叹气|咳嗽|清嗓子)\]|\((?:laugh|sigh|cough|clears throat)\))", re.IGNORECASE)
_GENERIC_BRACKET_NOTE_RE = re.compile(r"（[^）]{1,24}）|\([^)]{1,24}\)")


def sanitize_for_speech(text: str, *, preserve_vocal_events: bool = False) -> str:
    """Clean LLM markdown artifacts into natural spoken text."""
    value = (text or "").strip()
    if not value:
        return ""
    placeholders: list[str] = []
    if preserve_vocal_events:
        def _stash(match: re.Match[str]) -> str:
            placeholders.append(match.group(0))
            return f"\x00VOCALEVT{len(placeholders) - 1}\x00"

        value = _BREEZE_VOCAL_TAG_RE.sub(_stash, value)

    value = _URL_RE.sub("", value)
    value = _BULLET_PREFIX_RE.sub("", value)
    value = _MARKDOWN_DECORATION_RE.sub("", value)
    value = _GENERIC_BRACKET_NOTE_RE.sub("", value)
    value = _MULTISPACE_RE.sub(" ", value).strip()

    for idx, token in enumerate(placeholders):
        value = value.replace(f"\x00VOCALEVT{idx}\x00", token)
    return value.strip()


class ThinkingTagStripper:
    """Incrementally remove ``<think>...</think>`` and ``<thought>...</thought>`` spans."""

    _OPEN_TAGS = ("<think>", "<thought>")
    _CLOSE_TAGS = ("</think>", "</thought>")

    def __init__(self) -> None:
        self._inside_tag: str | None = None
        self._pending = ""
        self._has_emitted = False

    def feed(self, delta: str) -> str:
        if not delta:
            return ""
        self._pending += delta
        output: list[str] = []

        while self._pending:
            lowered = self._pending.lower()
            if self._inside_tag is not None:
                close_tag = f"</{self._inside_tag}>"
                end_idx = lowered.find(close_tag)
                if end_idx >= 0:
                    self._pending = self._pending[end_idx + len(close_tag) :]
                    self._inside_tag = None
                    continue
                # Retain only a tail short enough to match a split closing tag.
                keep = len(close_tag) - 1
                if len(self._pending) > keep:
                    self._pending = self._pending[-keep:]
                break

            # Look for the earliest opening thinking tag.
            earliest_idx = -1
            matched_tag = ""
            for tag in self._OPEN_TAGS:
                idx = lowered.find(tag)
                if idx >= 0 and (earliest_idx < 0 or idx < earliest_idx):
                    earliest_idx = idx
                    matched_tag = tag
            if earliest_idx >= 0:
                if earliest_idx > 0:
                    output.append(self._pending[:earliest_idx])
                self._pending = self._pending[earliest_idx + len(matched_tag) :]
                self._inside_tag = matched_tag[1:-1]
                continue

            # Hold back a possible partial prefix of an opening tag at the tail.
            partial_hold = self._partial_open_tag_suffix(lowered)
            if partial_hold > 0:
                safe = self._pending[:-partial_hold]
                if safe:
                    output.append(safe)
                self._pending = self._pending[-partial_hold:]
                break

            output.append(self._pending)
            self._pending = ""

        result = "".join(output)
        if not self._has_emitted:
            result = result.lstrip()
            if result:
                self._has_emitted = True
        return result

    def flush(self) -> str:
        if self._inside_tag is not None:
            self._pending = ""
            return ""
        remainder = self._pending
        self._pending = ""
        if not self._has_emitted:
            remainder = remainder.lstrip()
            if remainder:
                self._has_emitted = True
        return remainder

    @classmethod
    def _partial_open_tag_suffix(cls, lowered: str) -> int:
        max_hold = 0
        for tag in cls._OPEN_TAGS:
            limit = min(len(lowered), len(tag) - 1)
            for size in range(limit, 0, -1):
                if lowered.endswith(tag[:size]):
                    max_hold = max(max_hold, size)
                    break
        return max_hold


class StreamingTextSegmenter:
    """Cut incremental LLM text into natural, TTS-friendly sentence chunks.

    Supports an optional two-stage mode (``first_chunk_min_chars`` /
    ``first_chunk_soft_chars``): the very first spoken clause flushes early on
    soft or hard punctuation to minimise Time-to-First-Audio, while subsequent
    chunks merge into longer sentences for smooth prosody.
    """

    def __init__(
        self,
        hard_limit: int = 160,
        *,
        min_chunk_chars: int = 1,
        preferred_chunk_chars: int = 48,
        first_chunk_min_chars: int | None = None,
        first_chunk_soft_chars: int | None = None,
    ):
        self.hard_limit = max(1, hard_limit)
        self.min_chunk_chars = min(max(1, min_chunk_chars), self.hard_limit)
        self.preferred_chunk_chars = min(max(self.min_chunk_chars, preferred_chunk_chars), self.hard_limit)
        self.first_chunk_min_chars = (
            min(max(1, first_chunk_min_chars), self.hard_limit) if first_chunk_min_chars is not None else None
        )
        self.first_chunk_soft_chars = (
            min(max(self.first_chunk_min_chars or 1, first_chunk_soft_chars), self.hard_limit)
            if first_chunk_soft_chars is not None
            else None
        )
        self.buffer = ""
        self._emitted_count = 0
        self.hard_sentence_punct = set("!?。！？\n")
        self.sentence_punct = set(".!?。！？\n")
        self.soft_punct = set(",，、;；:：")

    @staticmethod
    def _is_ambiguous_dot_boundary(text_ending_with_dot: str, next_char: str | None) -> bool:
        """Return True when an ASCII '.' should NOT split the sentence.

        Protects decimals (99.9), versions (v0.17.1), ellipses (...), domains/URLs
        (https://example.com), abbreviations (e.g.), and numbered lists (1. 第一点).
        """
        if not text_ending_with_dot.endswith("."):
            return False
        prefix = text_ending_with_dot[:-1]
        if not prefix:
            return True
        prev = prefix[-1]
        if prev == "." or next_char == ".":
            return True
        if next_char is not None and (next_char.isalnum() or next_char in "/_-"):
            if prev.isalnum() or prev in "/_-":
                return True
        stripped_prefix = prefix.lstrip()
        if stripped_prefix.isdigit() and len(stripped_prefix) <= 3:
            return True
        tail_token = prefix.rsplit(None, 1)[-1].lower()
        if tail_token.startswith(("http://", "https://", "www.")) or "://" in tail_token:
            return True
        return False

    def feed(self, text_delta: str) -> list[str]:
        chunks: list[str] = []
        if not text_delta:
            return chunks
        for char in text_delta:
            if self.buffer.endswith("."):
                is_first_pending = self._emitted_count == 0 and self.first_chunk_min_chars is not None
                min_needed = self.first_chunk_min_chars if is_first_pending else self.min_chunk_chars
                assert min_needed is not None
                if (
                    len(self.buffer.strip()) >= min_needed
                    and not self._is_ambiguous_dot_boundary(self.buffer, char)
                ):
                    chunk = self._emit_flush()
                    if chunk:
                        chunks.append(chunk)

            self.buffer += char
            buffered_length = len(self.buffer.strip())
            is_first = self._emitted_count == 0 and self.first_chunk_min_chars is not None

            if is_first:
                assert self.first_chunk_min_chars is not None
                first_soft_limit = self.first_chunk_soft_chars or max(self.first_chunk_min_chars, 16)
                if char in self.hard_sentence_punct and buffered_length >= self.first_chunk_min_chars:
                    chunk = self._emit_flush()
                    if chunk:
                        chunks.append(chunk)
                    continue
                if char == ".":
                    continue
                if char in self.soft_punct and buffered_length >= self.first_chunk_min_chars:
                    chunk = self._emit_flush()
                    if chunk:
                        chunks.append(chunk)
                    continue
                if buffered_length >= first_soft_limit:
                    chunk = self._flush_soft_boundary(min_chars=self.first_chunk_min_chars)
                    if chunk:
                        self._emitted_count += 1
                        chunks.append(chunk)
                        continue
                    if buffered_length >= max(first_soft_limit + 12, 24):
                        chunk = self._flush_word_safe()
                        if chunk:
                            self._emitted_count += 1
                            chunks.append(chunk)
                            continue
                continue

            if char in self.hard_sentence_punct and buffered_length >= self.min_chunk_chars:
                chunk = self._emit_flush()
                if chunk:
                    chunks.append(chunk)
            elif char == ".":
                continue
            elif buffered_length >= self.preferred_chunk_chars:
                chunk = self._flush_soft_boundary(min_chars=self.min_chunk_chars)
                if chunk:
                    self._emitted_count += 1
                    chunks.append(chunk)
                elif buffered_length >= self.hard_limit:
                    chunk = self._flush_word_safe()
                    if chunk:
                        self._emitted_count += 1
                        chunks.append(chunk)
        return chunks

    def flush(self) -> str:
        return self._emit_flush()

    def reset(self) -> None:
        self.buffer = ""
        self._emitted_count = 0

    def _emit_flush(self) -> str:
        value = self.buffer.strip()
        self.buffer = ""
        if value:
            self._emitted_count += 1
        return value

    def _flush_word_safe(self) -> str:
        stripped = self.buffer.strip()
        cut = stripped.rfind(" ")
        if cut <= 0:
            self.buffer = ""
            return stripped
        head = stripped[:cut].strip()
        self.buffer = stripped[cut + 1 :]
        return head

    def _flush_soft_boundary(self, *, min_chars: int) -> str:
        stripped = self.buffer.strip()
        cut = max((stripped.rfind(punctuation) for punctuation in self.soft_punct), default=-1)
        if cut + 1 < min_chars:
            return ""
        head = stripped[: cut + 1].strip()
        self.buffer = stripped[cut + 1 :]
        return head
