from __future__ import annotations

from dataclasses import dataclass
from html.parser import HTMLParser
from io import BytesIO
from pathlib import PurePosixPath
import re
from typing import Literal
from urllib.parse import unquote
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

BatchSplitPreset = Literal["paragraph_balanced", "paragraph_long", "paragraph_strict", "subtitle_lines"]

MAX_BOOK_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_EPUB_EXTRACTED_BYTES = 60 * 1024 * 1024
MAX_BOOK_CHAPTERS = 800
MAX_BATCH_SEGMENTS = 5000

_CHAPTER_HEADING_RE = re.compile(
    r"^\s*(?:第\s*[零一二三四五六七八九十百千万两\d]+\s*[章节回卷部篇](?:\s*[^\r\n]{0,60})?|(?:序章|楔子|引子|前言|后记|尾声|番外)(?:\s*[^\r\n]{0,60})?|(?:chapter|part|volume)\s+\d+(?:[^\r\n]{0,60})?)\s*$",
    re.IGNORECASE,
)
_CLOSING_PUNCT_RE = re.compile(r'^[”’」』）】》"\'\)\]]+')
_STRONG_END_CHARS = set("。！？!?…")
_MEDIUM_END_CHARS = set("；;")
_SOFT_END_CHARS = set("，,、：:")
_HAS_ENDING_PUNCT_RE = re.compile(r'[。！？!?；;…，,、：:"\'”’」』）】》]$')
_SUBTITLE_ARROW_RE = re.compile(r"\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->")


@dataclass
class ParsedBookSegment:
    text: str
    chapter_index: int
    chapter_title: str


@dataclass
class ParsedBookResult:
    title: str
    source_name: str
    encoding: str
    chapter_count: int
    total_chars: int
    truncated: bool
    warnings: list[str]
    segments: list[ParsedBookSegment]


class _EpubHtmlTextExtractor(HTMLParser):
    _block_tags = {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article"}
    _ignored_tags = {"script", "style", "head", "title", "svg"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._ignored_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lowered = tag.casefold()
        if lowered in self._ignored_tags:
            self._ignored_depth += 1
        if not self._ignored_depth and lowered in self._block_tags:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lowered = tag.casefold()
        if lowered in self._ignored_tags and self._ignored_depth:
            self._ignored_depth -= 1
        if not self._ignored_depth and lowered in self._block_tags:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._ignored_depth:
            self.parts.append(data)

    def get_text(self) -> str:
        rows = [re.sub(r"[ \t]+", " ", row).strip() for row in "".join(self.parts).splitlines()]
        return "\n".join(row for row in rows if row)


def decode_text_bytes(data: bytes) -> tuple[str, str]:
    """Decode UTF-8 / UTF-16 / GB18030 / GBK / Big5 Chinese novel files without garbling."""
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig"), "utf-8-sig"
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16"), "utf-16"
    for encoding in ("utf-8", "gb18030", "utf-16", "big5"):
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace"), "utf-8-lossy"


def _preset_targets(preset: BatchSplitPreset, is_cloud: bool) -> tuple[int, int, int, int]:
    if preset == "paragraph_long":
        return (120, 440, 620, 70) if is_cloud else (90, 340, 440, 60)
    if preset == "paragraph_strict":
        return (0, 420, 600, 65) if is_cloud else (0, 280, 380, 55)
    return (90, 320, 480, 60) if is_cloud else (75, 240, 330, 50)


def _join_clauses_naturally(left: str, right: str) -> str:
    a = left.strip()
    b = right.strip()
    if not a:
        return b
    if not b:
        return a
    if _HAS_ENDING_PUNCT_RE.search(a):
        if a[-1].isascii() and a[-1].isalnum() and b[0].isascii() and b[0].isalnum():
            return f"{a} {b}"
        return f"{a}{b}"
    is_cjk = ("\u4e00" <= a[-1] <= "\u9fff") or ("\u4e00" <= b[0] <= "\u9fff")
    return f"{a}，{b}" if is_cjk else f"{a} {b}"


def _extend_past_closing_quotes(text: str, idx: int) -> int:
    match = _CLOSING_PUNCT_RE.match(text[idx:])
    return idx + len(match.group(0)) if match else idx


def _find_balanced_split(text: str, ideal: int, min_idx: int, max_idx: int) -> int:
    lo = max(1, min(min_idx, len(text) - 1))
    hi = max(lo, min(max_idx, len(text) - 1))
    tiers = (
        lambda ch: ch in _STRONG_END_CHARS,
        lambda ch: ch in _MEDIUM_END_CHARS,
        lambda ch: ch in _SOFT_END_CHARS,
        lambda ch: ch.isspace(),
    )
    for pred in tiers:
        best_idx = -1
        best_dist = 10**9
        for i in range(lo, hi + 1):
            if pred(text[i - 1]):
                candidate = _extend_past_closing_quotes(text, i)
                if candidate >= len(text):
                    continue
                dist = abs(candidate - ideal)
                if dist < best_dist:
                    best_dist = dist
                    best_idx = candidate
        if best_idx > 0:
            return best_idx
    return min(len(text) - 1, max(lo, min(ideal, hi)))


def split_long_paragraph_balanced(
    paragraph: str,
    target_chars: int,
    max_chars: int,
    min_tail_chars: int = 50,
) -> list[str]:
    clean = re.sub(r"\s+", " ", paragraph).strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]

    remaining_chunks = max(2, (len(clean) + max(80, target_chars) - 1) // max(80, target_chars))
    result: list[str] = []
    rest = clean

    while len(rest) > max_chars and remaining_chunks > 1:
        ideal = round(len(rest) / remaining_chunks)
        min_idx = max(int(ideal * 0.55), min_tail_chars)
        max_idx = min(max_chars, int(ideal * 1.32) + 1)
        cut = _find_balanced_split(rest, ideal, min_idx, max_idx)
        head = rest[:cut].strip()
        tail = rest[cut:].strip()
        if not head or not tail:
            break
        result.append(head)
        rest = tail
        remaining_chunks -= 1

    if rest:
        if result and len(rest) < min_tail_chars and len(result[-1]) + len(rest) <= int(max_chars * 1.2):
            result[-1] = f"{result[-1]}{rest}"
        elif len(rest) > max_chars:
            cursor = rest
            while len(cursor) > max_chars:
                cut = _find_balanced_split(cursor, target_chars, int(target_chars * 0.6), max_chars)
                head = cursor[:cut].strip()
                if not head:
                    head = cursor[:max_chars]
                    cut = max_chars
                result.append(head)
                cursor = cursor[cut:].strip()
            if cursor:
                result.append(cursor)
        else:
            result.append(rest)
    return [item for item in result if item]


def chunk_chapter_body(
    body_text: str,
    *,
    preset: BatchSplitPreset = "paragraph_balanced",
    is_cloud: bool = False,
    is_subtitle: bool = False,
    subtitle_cues: list[str] | None = None,
) -> list[str]:
    min_merge, target_chars, max_chars, min_tail = _preset_targets(preset, is_cloud)

    if preset == "subtitle_lines":
        if is_subtitle and subtitle_cues is not None:
            return [cue for cue in subtitle_cues if cue.strip()]
        return [line.strip() for line in body_text.splitlines() if line.strip()]

    paragraphs: list[str] = []
    if is_subtitle and subtitle_cues is not None:
        buf = ""
        for cue in subtitle_cues:
            if not buf:
                buf = cue
                continue
            combined = _join_clauses_naturally(buf, cue)
            ends_sent = buf[-1] in _STRONG_END_CHARS or buf[-1] in "”’」』"
            if len(combined) > target_chars and len(buf) >= min_merge and ends_sent:
                paragraphs.append(buf)
                buf = cue
            elif len(combined) > max_chars:
                paragraphs.append(buf)
                buf = cue
            else:
                buf = combined
        if buf:
            paragraphs.append(buf)
    else:
        normalized = body_text.replace("\r\n", "\n").replace("\r", "\n").strip()
        if not normalized:
            return []
        if re.search(r"\n\s*\n", normalized):
            for block in re.split(r"\n\s*\n+", normalized):
                lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
                if not lines:
                    continue
                para = lines[0]
                for ln in lines[1:]:
                    para = _join_clauses_naturally(para, ln)
                paragraphs.append(para)
        else:
            lines = [ln.strip() for ln in normalized.split("\n") if ln.strip()]
            if preset == "paragraph_strict":
                paragraphs = lines
            else:
                buf = ""
                for ln in lines:
                    if not buf:
                        buf = ln
                        continue
                    should_merge = len(buf) < min_merge and len(buf) + len(ln) + 1 <= max_chars
                    both_short = len(buf) < target_chars and len(ln) < min_merge and len(buf) + len(ln) + 1 <= target_chars
                    if should_merge or both_short:
                        buf = _join_clauses_naturally(buf, ln)
                    else:
                        paragraphs.append(buf)
                        buf = ln
                if buf:
                    paragraphs.append(buf)

    chunks: list[str] = []
    for para in paragraphs:
        chunks.extend(split_long_paragraph_balanced(para, target_chars, max_chars, min_tail))

    if preset != "paragraph_strict" and len(chunks) > 1:
        coalesced: list[str] = []
        for chunk in chunks:
            if (
                coalesced
                and len(chunk) < 28
                and len(coalesced[-1]) + len(chunk) + 1 <= int(max_chars * 1.15)
            ):
                coalesced[-1] = _join_clauses_naturally(coalesced[-1], chunk)
            else:
                coalesced.append(chunk)
        return coalesced
    return chunks


def _split_txt_into_chapters(text: str, fallback_title: str) -> list[tuple[str, str]]:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []
    chapters: list[tuple[str, list[str]]] = []
    current_title = fallback_title
    current_lines: list[str] = []
    saw_heading = False

    for raw_line in normalized.split("\n"):
        stripped = raw_line.strip()
        if stripped and len(stripped) <= 68 and _CHAPTER_HEADING_RE.match(stripped):
            saw_heading = True
            if current_lines:
                chapters.append((current_title, current_lines))
                current_lines = []
            current_title = stripped[:80]
        else:
            current_lines.append(raw_line)
    if current_lines:
        chapters.append((current_title, current_lines))

    if not saw_heading:
        return [(fallback_title, normalized)]

    cleaned: list[tuple[str, str]] = []
    for title, lines in chapters[:MAX_BOOK_CHAPTERS]:
        body = "\n".join(lines).strip()
        if body:
            cleaned.append((title, body))
    return cleaned or [(fallback_title, normalized)]


def _parse_epub_chapters(data: bytes, fallback_title: str) -> list[tuple[str, str]]:
    try:
        with ZipFile(BytesIO(data)) as archive:
            extracted_total = sum(info.file_size for info in archive.infolist())
            if extracted_total > MAX_EPUB_EXTRACTED_BYTES:
                raise ValueError("EPUB 解压后正文超过 60 MB 上限，请分册导入。")
            try:
                container = ElementTree.fromstring(archive.read("META-INF/container.xml"))
            except (KeyError, ElementTree.ParseError) as exc:
                raise ValueError("该 EPUB 缺少有效的 META-INF/container.xml。") from exc
            rootfile = container.find(".//{*}rootfile")
            opf_path = rootfile.get("full-path") if rootfile is not None else ""
            if not opf_path:
                raise ValueError("该 EPUB 未声明 OPF 目录路径。")
            try:
                package = ElementTree.fromstring(archive.read(opf_path))
            except (KeyError, ElementTree.ParseError) as exc:
                raise ValueError("该 EPUB 的 OPF 书籍目录无法解析。") from exc
            manifest = {
                item.get("id", ""): item.get("href", "")
                for item in package.findall(".//{*}manifest/{*}item")
                if item.get("id") and item.get("href")
            }
            spine = [item.get("idref", "") for item in package.findall(".//{*}spine/{*}itemref")]
            if not spine:
                raise ValueError("该 EPUB 没有可读取的正文目录。")
            base = PurePosixPath(opf_path).parent
            chapters: list[tuple[str, str]] = []
            for pos, item_id in enumerate(spine, start=1):
                href = manifest.get(item_id)
                if not href:
                    continue
                clean_href = unquote(href.split("#", 1)[0].split("?", 1)[0])
                member_path = str((base / clean_href).as_posix())
                try:
                    raw = archive.read(member_path)
                except KeyError:
                    continue
                decoded, _ = decode_text_bytes(raw)
                extractor = _EpubHtmlTextExtractor()
                extractor.feed(decoded)
                text = extractor.get_text().strip()
                if not text:
                    continue
                rows = text.splitlines()
                title = rows[0][:80] if rows and (_CHAPTER_HEADING_RE.match(rows[0]) or len(rows[0]) <= 50) else f"第 {pos} 章"
                body = "\n".join(rows[1:]).strip() if title == rows[0][:80] and len(rows) > 1 else text
                if body:
                    chapters.append((title, body))
                if len(chapters) >= MAX_BOOK_CHAPTERS:
                    break
    except BadZipFile as exc:
        raise ValueError("EPUB 文件已损坏或不是有效的 ZIP 格式。") from exc
    if not chapters:
        raise ValueError("未能从该 EPUB 中提取到正文。")
    return chapters


def parse_batch_source_file(
    *,
    filename: str,
    data: bytes,
    preset: BatchSplitPreset = "paragraph_balanced",
    is_cloud: bool = False,
    include_chapter_heading_in_speech: bool = True,
    max_segments: int = MAX_BATCH_SEGMENTS,
) -> ParsedBookResult:
    if not data:
        raise ValueError("上传的文本文件为空。")
    if len(data) > MAX_BOOK_UPLOAD_BYTES:
        raise ValueError("文件超过 25 MB 上限，请拆分后导入。")

    source_name = (filename or "未命名文稿.txt").strip() or "未命名文稿.txt"
    suffix = PurePosixPath(source_name).suffix.casefold()
    book_title = PurePosixPath(source_name).stem.strip()[:80] or "未命名配音项目"
    warnings: list[str] = []

    if suffix == ".epub":
        chapters = _parse_epub_chapters(data, book_title)
        encoding = "epub"
        is_subtitle = False
        subtitle_cues: list[str] | None = None
    elif suffix in {".txt", ".md", ".srt", ".vtt", ""}:
        decoded, encoding = decode_text_bytes(data)
        if encoding == "utf-8-lossy":
            warnings.append("文件编码不标准，已自动兼容容错解码。")
        is_subtitle = suffix in {".srt", ".vtt"} or bool(_SUBTITLE_ARROW_RE.search(decoded))
        if is_subtitle:
            cues: list[str] = []
            for block in re.split(r"\n\s*\n+", decoded.replace("\r\n", "\n").replace("\r", "\n").strip()):
                lines = [
                    ln.strip()
                    for ln in block.split("\n")
                    if ln.strip()
                    and not ln.strip().isdigit()
                    and "-->" not in ln
                    and not ln.strip().upper().startswith("WEBVTT")
                ]
                joined = re.sub(r"\s+", " ", " ".join(lines)).strip()
                if joined:
                    cues.append(joined)
            subtitle_cues = cues
            chapters = [(book_title, "")]
        else:
            subtitle_cues = None
            chapters = _split_txt_into_chapters(decoded, book_title)
    else:
        raise ValueError("支持导入 TXT、EPUB、MD、SRT、VTT 文件。")

    segments: list[ParsedBookSegment] = []
    truncated = False
    multi_chapter = len(chapters) > 1

    for ch_idx, (ch_title, ch_body) in enumerate(chapters):
        chunks = chunk_chapter_body(
            ch_body,
            preset=preset,
            is_cloud=is_cloud,
            is_subtitle=is_subtitle,
            subtitle_cues=subtitle_cues,
        )
        if not chunks:
            continue
        if multi_chapter and include_chapter_heading_in_speech and preset != "subtitle_lines":
            clean_heading = ch_title.strip()
            if clean_heading and not chunks[0].startswith(clean_heading):
                sep = "。" if not _HAS_ENDING_PUNCT_RE.search(clean_heading) else ""
                chunks[0] = f"{clean_heading}{sep}\n{chunks[0]}"

        for chunk in chunks:
            if len(segments) >= max_segments:
                truncated = True
                break
            segments.append(
                ParsedBookSegment(
                    text=chunk[:5000],
                    chapter_index=ch_idx,
                    chapter_title=ch_title[:80],
                )
            )
        if truncated:
            warnings.append(f"内容超过单项目上限 {max_segments} 段，已自动截取前 {max_segments} 段；超长全本建议分卷导入。")
            break

    if not segments:
        raise ValueError("未能从文件中解析出可配音的正文段落。")

    chapter_indices = {s.chapter_index for s in segments}
    return ParsedBookResult(
        title=book_title,
        source_name=source_name,
        encoding=encoding,
        chapter_count=len(chapter_indices),
        total_chars=sum(len(s.text) for s in segments),
        truncated=truncated,
        warnings=warnings,
        segments=segments,
    )
