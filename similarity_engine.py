"""Text preprocessing, boilerplate removal, TF-IDF cosine similarity, and block diffing."""

from __future__ import annotations

import difflib
import hashlib
import itertools
import re
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

WORD_RE = re.compile(r"[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")


def decode_file_bytes(raw_bytes: bytes) -> str:
    """Decode uploaded bytes as UTF-8, strip leading BOM, and normalize line endings."""
    text = raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def compute_sha256(text: str) -> str:
    """Compute SHA-256 hex digest over whitespace-normalized text."""
    normalized = " ".join(text.split())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _compile_boilerplate_patterns(boilerplate: str) -> list[re.Pattern[str]]:
    """Build case-insensitive regex patterns for full boilerplate, lines, and sentences."""
    full_tokens = WORD_RE.findall(boilerplate)
    if not full_tokens:
        return []

    non_empty_lines = [line.strip() for line in boilerplate.splitlines() if line.strip()]
    allow_short_lines = len(full_tokens) < 4 or len(non_empty_lines) <= 1

    token_sequences: list[tuple[str, ...]] = []
    seen: set[tuple[str, ...]] = set()

    def _add_chunk(tokens: list[str]) -> None:
        key = tuple(tok.lower() for tok in tokens)
        if tokens and key not in seen:
            seen.add(key)
            token_sequences.append(tuple(tokens))

    if len(full_tokens) >= 3:
        _add_chunk(full_tokens)

    for line in non_empty_lines:
        line_tokens = WORD_RE.findall(line)
        if len(line_tokens) >= 4 or (allow_short_lines and line_tokens):
            _add_chunk(line_tokens)

        for sentence in _SENTENCE_SPLIT_RE.split(line):
            sentence_tokens = WORD_RE.findall(sentence)
            if len(sentence_tokens) >= 4:
                _add_chunk(sentence_tokens)

    patterns: list[re.Pattern[str]] = []
    for tokens in token_sequences:
        body = r"[\W_]+".join(re.escape(tok) for tok in tokens)
        patterns.append(
            re.compile(rf"(?<![A-Za-z0-9]){body}(?![A-Za-z0-9])", re.IGNORECASE)
        )
    return patterns


def find_boilerplate_spans(text: str, boilerplate: str) -> list[tuple[int, int]]:
    """Return sorted, merged character spans matching boilerplate in text."""
    if not text or not boilerplate or not boilerplate.strip():
        return []

    patterns = _compile_boilerplate_patterns(boilerplate)
    if not patterns:
        return []

    raw_spans: list[tuple[int, int]] = []
    for pattern in patterns:
        for match in pattern.finditer(text):
            raw_spans.append((match.start(), match.end()))

    if not raw_spans:
        return []

    raw_spans.sort()
    merged: list[tuple[int, int]] = [raw_spans[0]]
    for start, end in raw_spans[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def strip_boilerplate(text: str, boilerplate: str) -> str:
    """Replace matched boilerplate spans in text with single spaces."""
    spans = find_boilerplate_spans(text, boilerplate)
    if not spans:
        return text

    parts: list[str] = []
    cursor = 0
    for start, end in spans:
        parts.append(text[cursor:start])
        parts.append(" ")
        cursor = end
    parts.append(text[cursor:])
    return "".join(parts)


def _tokenize_with_offsets(text: str) -> list[tuple[str, int, int]]:
    """Tokenize text into (token, start_offset, end_offset) tuples."""
    return [(m.group(0), m.start(), m.end()) for m in WORD_RE.finditer(text)]


def _prepare_sequence_tokens(
    tokens: list[tuple[str, int, int]],
    bp_spans: list[tuple[int, int]],
    side_label: str,
) -> tuple[list[str], list[bool]]:
    """Convert word tokens into lowercase words or unique boilerplate sentinels."""
    words: list[str] = []
    is_bp: list[bool] = []
    span_idx = 0
    span_count = len(bp_spans)

    for idx, (tok, t_start, t_end) in enumerate(tokens):
        while span_idx < span_count and bp_spans[span_idx][1] <= t_start:
            span_idx += 1
        overlaps = span_idx < span_count and bp_spans[span_idx][0] < t_end
        if overlaps:
            words.append(f"__bp_{side_label}_{idx}__")
            is_bp.append(True)
        else:
            words.append(tok.lower())
            is_bp.append(False)

    return words, is_bp


def extract_matching_blocks(
    raw_a: str,
    raw_b: str,
    boilerplate: str = "",
    min_block_words: int = 4,
) -> list[dict[str, Any]]:
    """Find contiguous non-boilerplate word-sequence matches with raw character offsets."""
    spans_a = find_boilerplate_spans(raw_a, boilerplate)
    spans_b = find_boilerplate_spans(raw_b, boilerplate)

    tokens_a = _tokenize_with_offsets(raw_a)
    tokens_b = _tokenize_with_offsets(raw_b)
    if not tokens_a or not tokens_b:
        return []

    words_a, is_bp_a = _prepare_sequence_tokens(tokens_a, spans_a, "a")
    words_b, is_bp_b = _prepare_sequence_tokens(tokens_b, spans_b, "b")

    matcher = difflib.SequenceMatcher(None, words_a, words_b, autojunk=False)
    blocks: list[dict[str, Any]] = []
    block_index = 1

    for match in matcher.get_matching_blocks():
        if match.size < min_block_words or match.size <= 0:
            continue
        if any(is_bp_a[match.a : match.a + match.size]) or any(
            is_bp_b[match.b : match.b + match.size]
        ):
            continue

        a_start = tokens_a[match.a][1]
        a_end = tokens_a[match.a + match.size - 1][2]
        b_start = tokens_b[match.b][1]
        b_end = tokens_b[match.b + match.size - 1][2]
        excerpt = raw_a[a_start:a_end][:140]

        blocks.append(
            {
                "index": block_index,
                "a_start": a_start,
                "a_end": a_end,
                "b_start": b_start,
                "b_end": b_end,
                "word_count": match.size,
                "excerpt": excerpt,
            }
        )
        block_index += 1

    return blocks


def _compute_cosine_matrix(cleaned_texts: list[str]) -> np.ndarray:
    """Compute pairwise TF-IDF cosine similarity matrix with empty-vocabulary fallbacks."""
    n = len(cleaned_texts)
    try:
        vectorizer = TfidfVectorizer(stop_words="english")
        tfidf_matrix = vectorizer.fit_transform(cleaned_texts)
        return cosine_similarity(tfidf_matrix)
    except ValueError:
        try:
            fallback_vectorizer = TfidfVectorizer(
                stop_words=None,
                token_pattern=r"(?u)\b\w+\b",
            )
            tfidf_matrix = fallback_vectorizer.fit_transform(cleaned_texts)
            return cosine_similarity(tfidf_matrix)
        except ValueError:
            return np.zeros((n, n), dtype=float)


def analyze_submissions(
    files_input: list[tuple[str, bytes]],
    boilerplate: str = "",
    min_words: int = 20,
) -> dict[str, Any]:
    """Run validation, TF-IDF cosine scoring, exact duplicate detection, and block matching."""
    submissions: list[dict[str, Any]] = []
    valid_indices: list[int] = []

    for idx, (filename, raw_bytes) in enumerate(files_input):
        raw_text = decode_file_bytes(raw_bytes)
        char_count = len(raw_text)
        word_count = len(WORD_RE.findall(raw_text))
        sha256_hash = compute_sha256(raw_text)

        if word_count == 0:
            status = "empty"
        elif word_count < min_words:
            status = "short"
        else:
            status = "valid"
            valid_indices.append(idx)

        submissions.append(
            {
                "filename": filename,
                "word_count": word_count,
                "char_count": char_count,
                "sha256_hash": sha256_hash,
                "status": status,
                "raw_text": raw_text,
            }
        )

    total_files = len(submissions)
    valid_files = len(valid_indices)
    notice: str | None = None

    if valid_files < 2:
        notice = (
            f"Only {valid_files} valid file(s) met the minimum word threshold "
            f"({min_words} words). At least 2 valid files are needed for pairwise comparison."
        )
        summary = {
            "total_files": total_files,
            "valid_files": valid_files,
            "total_pairs": 0,
            "flagged_pairs": 0,
            "highest_similarity": 0.0,
        }
        return {
            "submissions": submissions,
            "comparisons": [],
            "summary": summary,
            "notice": notice,
        }

    cleaned_texts: list[str] = []
    for idx in valid_indices:
        stripped = strip_boilerplate(submissions[idx]["raw_text"], boilerplate)
        tokens = [tok.lower() for tok in WORD_RE.findall(stripped)]
        cleaned_texts.append(" ".join(tokens))

    sim_matrix = _compute_cosine_matrix(cleaned_texts)
    total_pairs = valid_files * (valid_files - 1) // 2

    comparisons: list[dict[str, Any]] = []
    for i, j in itertools.combinations(range(valid_files), 2):
        idx_a = valid_indices[i]
        idx_b = valid_indices[j]
        sub_a = submissions[idx_a]
        sub_b = submissions[idx_b]

        is_exact_duplicate = sub_a["sha256_hash"] == sub_b["sha256_hash"]
        if is_exact_duplicate:
            similarity_score = 100.0
        else:
            raw_cos = max(0.0, min(1.0, float(sim_matrix[i, j])))
            similarity_score = round(raw_cos * 100.0, 1)

        if total_pairs <= 300 or similarity_score >= 5.0 or is_exact_duplicate:
            matching_blocks = extract_matching_blocks(
                sub_a["raw_text"],
                sub_b["raw_text"],
                boilerplate=boilerplate,
            )
        else:
            matching_blocks = []

        matched_words = sum(block["word_count"] for block in matching_blocks)
        comparisons.append(
            {
                "file_a_idx": idx_a,
                "file_b_idx": idx_b,
                "similarity_score": similarity_score,
                "is_exact_duplicate": is_exact_duplicate,
                "matching_blocks": matching_blocks,
                "matched_words": matched_words,
            }
        )

    comparisons.sort(
        key=lambda comp: (
            comp["similarity_score"],
            comp["is_exact_duplicate"],
            comp["matched_words"],
        ),
        reverse=True,
    )

    flagged_pairs = sum(
        1
        for comp in comparisons
        if comp["similarity_score"] >= 50.0 or comp["is_exact_duplicate"]
    )
    highest_similarity = max((comp["similarity_score"] for comp in comparisons), default=0.0)

    summary = {
        "total_files": total_files,
        "valid_files": valid_files,
        "total_pairs": len(comparisons),
        "flagged_pairs": flagged_pairs,
        "highest_similarity": highest_similarity,
    }

    return {
        "submissions": submissions,
        "comparisons": comparisons,
        "summary": summary,
        "notice": notice,
    }
