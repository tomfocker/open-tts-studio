from __future__ import annotations

from dataclasses import dataclass, field
from html.parser import HTMLParser
from io import BytesIO
from pathlib import PurePosixPath
import posixpath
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
_DRAMA_LINE_RE = re.compile(
    r"^\s*(?P<speaker>[^：:()（）\[\]【】\s]{1,16})(?:[（(](?P<emotion>[^）)]{1,28})[）)])?\s*[：:]\s*(?P<line>.+?)\s*$"
)
_NON_SPEAKER_PREFIXES = {
    "http",
    "https",
    "ftp",
    "file",
    "备注",
    "说明",
    "注意",
    "时间",
    "地点",
    "场景",
    "背景",
    "音效",
    "bgm",
    "chapter",
    "part",
}


@dataclass
class ParsedBookSegment:
    text: str
    chapter_index: int
    chapter_title: str
    speaker_name: str | None = None
    emotion: str | None = None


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
    project_mode: Literal["narration", "drama"] = "narration"
    roles: list[str] = field(default_factory=list)


class _EpubHtmlTextExtractor(HTMLParser):
    _block_tags = {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article"}
    _heading_tags = {"h1", "h2", "h3"}
    _ignored_tags = {"script", "style", "head", "title", "svg"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._ignored_depth = 0
        self._heading_depth = 0
        self._heading_buf: list[str] = []
        self.first_heading: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lowered = tag.casefold()
        if lowered in self._ignored_tags:
            self._ignored_depth += 1
        if not self._ignored_depth and lowered in self._block_tags:
            self.parts.append("\n")
        if not self._ignored_depth and lowered in self._heading_tags:
            self._heading_depth += 1
            if self.first_heading is None:
                self._heading_buf = []

    def handle_endtag(self, tag: str) -> None:
        lowered = tag.casefold()
        if lowered in self._ignored_tags and self._ignored_depth:
            self._ignored_depth -= 1
        if not self._ignored_depth and lowered in self._heading_tags and self._heading_depth:
            self._heading_depth -= 1
            if self._heading_depth == 0 and self.first_heading is None:
                candidate = re.sub(r"[ \t]+", " ", "".join(self._heading_buf)).strip()
                if candidate:
                    self.first_heading = candidate
                self._heading_buf = []
        if not self._ignored_depth and lowered in self._block_tags:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._ignored_depth:
            self.parts.append(data)
            if self._heading_depth > 0 and self.first_heading is None:
                self._heading_buf.append(data)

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


def _resolve_epub_member_path(opf_path: str, href: str, available_names: set[str]) -> str | None:
    clean_href = unquote(href.split("#", 1)[0].split("?", 1)[0]).replace("\\", "/").strip()
    if not clean_href:
        return None
    base_dir = PurePosixPath(opf_path.replace("\\", "/")).parent.as_posix()
    joined = clean_href if base_dir in {"", "."} else posixpath.join(base_dir, clean_href)
    normalized = posixpath.normpath(joined).lstrip("/")
    if normalized.startswith("./"):
        normalized = normalized[2:]
    if normalized in available_names:
        return normalized
    lowered = normalized.casefold()
    for candidate in available_names:
        if candidate.casefold() == lowered:
            return candidate
    return None


def parse_epub_chapters_safe(
    data: bytes,
    fallback_title: str,
    *,
    max_extracted_bytes: int = MAX_EPUB_EXTRACTED_BYTES,
    max_chapters: int = MAX_BOOK_CHAPTERS,
) -> list[tuple[str, str]]:
    try:
        with ZipFile(BytesIO(data)) as archive:
            infos = archive.infolist()
            extracted_total = sum(info.file_size for info in infos)
            if extracted_total > max_extracted_bytes:
                limit_mb = max(1, max_extracted_bytes // (1024 * 1024))
                raise ValueError(f"EPUB 解压后正文超过 {limit_mb} MB 上限，请分册导入。")
            available_names = {info.filename for info in infos}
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
            chapters: list[tuple[str, str]] = []
            for pos, item_id in enumerate(spine, start=1):
                href = manifest.get(item_id)
                if not href:
                    continue
                member_path = _resolve_epub_member_path(opf_path, href, available_names)
                if not member_path:
                    continue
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
                first_row = rows[0] if rows else ""
                has_explicit_heading = bool(
                    first_row
                    and (
                        (extractor.first_heading and first_row == extractor.first_heading)
                        or _CHAPTER_HEADING_RE.match(first_row)
                    )
                )
                if has_explicit_heading:
                    title = first_row[:80]
                    body = "\n".join(rows[1:]).strip() if len(rows) > 1 else first_row
                else:
                    title = f"第 {pos} 章"
                    body = text
                if body:
                    chapters.append((title, body))
                if len(chapters) >= max_chapters:
                    break
    except BadZipFile as exc:
        raise ValueError("EPUB 文件已损坏或不是有效的 ZIP 格式。") from exc
    if not chapters:
        raise ValueError("未能从该 EPUB 中提取到正文。")
    return chapters


def _parse_epub_chapters(data: bytes, fallback_title: str) -> list[tuple[str, str]]:
    return parse_epub_chapters_safe(
        data,
        fallback_title,
        max_extracted_bytes=MAX_EPUB_EXTRACTED_BYTES,
        max_chapters=MAX_BOOK_CHAPTERS,
    )


def parse_docx_chapters(data: bytes, fallback_title: str) -> list[tuple[str, str]]:
    """Dependency-free DOCX reader using stdlib zipfile + ElementTree."""
    try:
        with ZipFile(BytesIO(data)) as archive:
            extracted_total = sum(info.file_size for info in archive.infolist())
            if extracted_total > MAX_EPUB_EXTRACTED_BYTES:
                raise ValueError("DOCX 解压后体积超过 60 MB 上限，请拆分后导入。")
            try:
                doc_xml = archive.read("word/document.xml")
            except KeyError as exc:
                raise ValueError("该 DOCX 缺少有效的 word/document.xml 正文。") from exc
    except BadZipFile as exc:
        raise ValueError("DOCX 文件已损坏或不是有效的 Word 文档。") from exc

    try:
        root = ElementTree.fromstring(doc_xml)
    except ElementTree.ParseError as exc:
        raise ValueError("DOCX 正文 XML 解析失败。") from exc

    paragraphs: list[tuple[bool, str]] = []
    for p_el in root.iter():
        if not p_el.tag.endswith("}p") and p_el.tag != "p":
            continue
        is_heading = False
        for style_el in p_el.iter():
            if style_el.tag.endswith("}pStyle") or style_el.tag == "pStyle":
                style_val = ""
                for attr_k, attr_v in style_el.attrib.items():
                    if attr_k.endswith("}val") or attr_k == "val":
                        style_val = (attr_v or "").casefold()
                        break
                if any(tok in style_val for tok in ("heading1", "heading2", "heading3", "标题", "title", "heading")):
                    is_heading = True
                    break
        parts: list[str] = []
        for node in p_el.iter():
            local = node.tag.rsplit("}", 1)[-1]
            if local == "t" and node.text:
                parts.append(node.text)
            elif local == "tab":
                parts.append(" ")
            elif local in {"br", "cr"}:
                parts.append("\n")
        line = re.sub(r"[ \t]+", " ", "".join(parts)).strip()
        if line:
            paragraphs.append((is_heading, line))

    if not paragraphs:
        raise ValueError("未能从该 DOCX 中提取到正文。")

    chapters: list[tuple[str, list[str]]] = []
    current_title = fallback_title
    current_lines: list[str] = []
    saw_heading = False
    for is_heading, text in paragraphs:
        is_chapter_mark = (is_heading and len(text) <= 80) or (len(text) <= 68 and bool(_CHAPTER_HEADING_RE.match(text)))
        if is_chapter_mark:
            saw_heading = True
            if current_lines:
                chapters.append((current_title, current_lines))
                current_lines = []
            current_title = text[:80]
        else:
            current_lines.append(text)
    if current_lines:
        chapters.append((current_title, current_lines))

    if not saw_heading:
        return [(fallback_title, "\n\n".join(text for _, text in paragraphs))]

    cleaned: list[tuple[str, str]] = []
    for title, lines in chapters[:MAX_BOOK_CHAPTERS]:
        body = "\n\n".join(lines).strip()
        if body:
            cleaned.append((title, body))
    return cleaned or [(fallback_title, "\n\n".join(text for _, text in paragraphs))]


def _parse_drama_chapters(
    chapters: list[tuple[str, str]],
    *,
    force_drama: bool = False,
) -> tuple[list[ParsedBookSegment], list[str]] | None:
    """Detect and parse multi-role drama script lines: 角色（情绪）：台词."""
    total_candidate_lines = 0
    matched_lines = 0
    speakers_order: list[str] = []
    speaker_set: set[str] = set()
    parsed_rows: list[tuple[int, str, str | None, str | None, str]] = []

    for ch_idx, (ch_title, ch_body) in enumerate(chapters):
        for raw_line in ch_body.replace("\r\n", "\n").replace("\r", "\n").splitlines():
            stripped = raw_line.strip()
            if not stripped:
                continue
            if _CHAPTER_HEADING_RE.match(stripped):
                continue
            total_candidate_lines += 1
            m = _DRAMA_LINE_RE.match(stripped)
            if m:
                speaker = m.group("speaker").strip()
                emotion = (m.group("emotion") or "").strip() or None
                line = m.group("line").strip()
                if (
                    speaker
                    and line
                    and speaker.casefold() not in _NON_SPEAKER_PREFIXES
                    and not speaker.isdigit()
                    and not _CHAPTER_HEADING_RE.match(speaker)
                ):
                    matched_lines += 1
                    if speaker not in speaker_set:
                        speaker_set.add(speaker)
                        speakers_order.append(speaker)
                    parsed_rows.append((ch_idx, ch_title, speaker, emotion, line))
                    continue
            parsed_rows.append((ch_idx, ch_title, None, None, stripped))

    if not force_drama:
        if total_candidate_lines < 3 or matched_lines < 3:
            return None
        if len(speakers_order) < 2:
            return None
        if matched_lines / max(1, total_candidate_lines) < 0.6:
            return None
    else:
        if matched_lines == 0:
            return None

    segments: list[ParsedBookSegment] = []
    for ch_idx, ch_title, speaker, emotion, line in parsed_rows:
        eff_speaker = speaker or ("旁白" if "旁白" in speaker_set or force_drama else None)
        if eff_speaker and eff_speaker not in speaker_set:
            speaker_set.add(eff_speaker)
            speakers_order.append(eff_speaker)
        segments.append(
            ParsedBookSegment(
                text=line[:5000],
                chapter_index=ch_idx,
                chapter_title=ch_title[:80],
                speaker_name=eff_speaker,
                emotion=emotion,
            )
        )
    return segments, speakers_order[:24]


def parse_batch_source_file(
    *,
    filename: str,
    data: bytes,
    preset: BatchSplitPreset = "paragraph_balanced",
    is_cloud: bool = False,
    include_chapter_heading_in_speech: bool = True,
    max_segments: int = MAX_BATCH_SEGMENTS,
    project_mode: Literal["auto", "narration", "drama"] = "auto",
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
    elif suffix == ".docx":
        chapters = parse_docx_chapters(data, book_title)
        encoding = "docx"
        is_subtitle = False
        subtitle_cues = None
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
        raise ValueError("支持导入 TXT、EPUB、DOCX、MD、SRT、VTT 文件。")

    if not is_subtitle and project_mode in {"auto", "drama"}:
        drama_parsed = _parse_drama_chapters(chapters, force_drama=(project_mode == "drama"))
        if drama_parsed is not None:
            drama_segments, drama_roles = drama_parsed
            truncated = len(drama_segments) > max_segments
            if truncated:
                drama_segments = drama_segments[:max_segments]
                warnings.append(f"剧本超过单项目上限 {max_segments} 句，已自动截取前 {max_segments} 句。")
            chapter_indices = {s.chapter_index for s in drama_segments}
            return ParsedBookResult(
                title=book_title,
                source_name=source_name,
                encoding=encoding,
                chapter_count=max(1, len(chapter_indices)),
                total_chars=sum(len(s.text) for s in drama_segments),
                truncated=truncated,
                warnings=warnings,
                segments=drama_segments,
                project_mode="drama",
                roles=drama_roles,
            )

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
        project_mode="narration",
        roles=[],
    )
