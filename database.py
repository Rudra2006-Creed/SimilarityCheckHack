"""SQLite persistence layer for SimiCheck — Assignment Similarity Detector."""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from typing import Any

DEFAULT_DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "simicheck.db")

VALID_REVIEW_STATUSES = ("unreviewed", "flagged", "cleared")


def get_connection(db_path: str | os.PathLike[str] = DEFAULT_DB_PATH) -> sqlite3.Connection:
    """Open a SQLite connection with Row factory and foreign keys enabled."""
    resolved = db_path if db_path is not None else DEFAULT_DB_PATH
    path_str = os.fspath(resolved)
    if path_str != ":memory:" and not path_str.startswith("file:"):
        parent = os.path.dirname(os.path.abspath(path_str))
        if parent:
            os.makedirs(parent, exist_ok=True)

    conn = sqlite3.connect(path_str)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db(db_path: str | os.PathLike[str] = DEFAULT_DB_PATH) -> None:
    """Create database tables and indexes if they do not already exist."""
    conn = get_connection(db_path)
    try:
        with conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS analyses (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    boilerplate_text TEXT NOT NULL DEFAULT '',
                    min_words INTEGER NOT NULL DEFAULT 20,
                    total_files INTEGER NOT NULL DEFAULT 0,
                    valid_files INTEGER NOT NULL DEFAULT 0,
                    total_pairs INTEGER NOT NULL DEFAULT 0,
                    flagged_pairs INTEGER NOT NULL DEFAULT 0,
                    highest_similarity REAL NOT NULL DEFAULT 0.0
                );

                CREATE TABLE IF NOT EXISTS submissions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    analysis_id INTEGER NOT NULL,
                    filename TEXT NOT NULL,
                    word_count INTEGER NOT NULL,
                    char_count INTEGER NOT NULL,
                    sha256_hash TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('valid', 'short', 'empty')),
                    raw_text TEXT NOT NULL,
                    FOREIGN KEY(analysis_id) REFERENCES analyses(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS comparisons (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    analysis_id INTEGER NOT NULL,
                    file_a_id INTEGER NOT NULL,
                    file_b_id INTEGER NOT NULL,
                    similarity_score REAL NOT NULL,
                    is_exact_duplicate INTEGER NOT NULL DEFAULT 0,
                    matching_blocks_json TEXT NOT NULL DEFAULT '[]',
                    review_status TEXT NOT NULL DEFAULT 'unreviewed'
                        CHECK(review_status IN ('unreviewed', 'flagged', 'cleared')),
                    teacher_note TEXT NOT NULL DEFAULT '',
                    FOREIGN KEY(analysis_id) REFERENCES analyses(id) ON DELETE CASCADE,
                    FOREIGN KEY(file_a_id) REFERENCES submissions(id) ON DELETE CASCADE,
                    FOREIGN KEY(file_b_id) REFERENCES submissions(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_submissions_analysis_id
                    ON submissions(analysis_id);

                CREATE INDEX IF NOT EXISTS idx_comparisons_analysis_id
                    ON comparisons(analysis_id);

                CREATE INDEX IF NOT EXISTS idx_comparisons_analysis_score
                    ON comparisons(analysis_id, similarity_score DESC);
                """
            )
    finally:
        conn.close()


def create_analysis(
    db_path: str | os.PathLike[str],
    title: str,
    boilerplate_text: str,
    min_words: int,
    submissions_data: list[dict[str, Any]],
    comparisons_data: list[dict[str, Any]],
    summary_metrics: dict[str, Any],
) -> int:
    """Persist an analysis batch, its submissions, and pairwise comparisons in one transaction."""
    created_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    total_files = int(summary_metrics.get("total_files", len(submissions_data)))
    valid_files = int(summary_metrics.get("valid_files", 0))
    total_pairs = int(summary_metrics.get("total_pairs", len(comparisons_data)))
    flagged_pairs = int(summary_metrics.get("flagged_pairs", 0))
    highest_similarity = float(summary_metrics.get("highest_similarity", 0.0))

    conn = get_connection(db_path)
    try:
        with conn:
            cur = conn.execute(
                """
                INSERT INTO analyses (
                    title, created_at, boilerplate_text, min_words,
                    total_files, valid_files, total_pairs, flagged_pairs, highest_similarity
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    title,
                    created_at,
                    boilerplate_text,
                    int(min_words),
                    total_files,
                    valid_files,
                    total_pairs,
                    flagged_pairs,
                    highest_similarity,
                ),
            )
            analysis_id = int(cur.lastrowid)

            idx_to_submission_id: dict[int, int] = {}
            for idx, sub in enumerate(submissions_data):
                sub_cur = conn.execute(
                    """
                    INSERT INTO submissions (
                        analysis_id, filename, word_count, char_count,
                        sha256_hash, status, raw_text
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        analysis_id,
                        sub["filename"],
                        int(sub["word_count"]),
                        int(sub["char_count"]),
                        sub["sha256_hash"],
                        sub["status"],
                        sub["raw_text"],
                    ),
                )
                idx_to_submission_id[idx] = int(sub_cur.lastrowid)

            for comp in comparisons_data:
                matching_blocks_json = json.dumps(comp.get("matching_blocks", []))
                conn.execute(
                    """
                    INSERT INTO comparisons (
                        analysis_id, file_a_id, file_b_id, similarity_score,
                        is_exact_duplicate, matching_blocks_json
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        analysis_id,
                        idx_to_submission_id[comp["file_a_idx"]],
                        idx_to_submission_id[comp["file_b_idx"]],
                        float(comp["similarity_score"]),
                        1 if comp.get("is_exact_duplicate") else 0,
                        matching_blocks_json,
                    ),
                )

        return analysis_id
    finally:
        conn.close()


def _serialize_analysis_row(row: sqlite3.Row) -> dict[str, Any]:
    """Convert an analyses table row into a response dictionary."""
    data = dict(row)
    data["has_boilerplate"] = bool(row["boilerplate_text"].strip())
    return data


def list_analyses(db_path: str | os.PathLike[str] = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    """Return all stored analyses ordered newest first."""
    conn = get_connection(db_path)
    try:
        rows = conn.execute(
            """
            SELECT id, title, created_at, boilerplate_text, min_words,
                   total_files, valid_files, total_pairs, flagged_pairs, highest_similarity
            FROM analyses
            ORDER BY created_at DESC, id DESC
            """
        ).fetchall()
        return [_serialize_analysis_row(row) for row in rows]
    finally:
        conn.close()


def get_analysis(
    db_path: str | os.PathLike[str],
    analysis_id: int,
) -> dict[str, Any] | None:
    """Return full analysis metadata, submissions (without raw_text), and ranked comparisons."""
    conn = get_connection(db_path)
    try:
        analysis_row = conn.execute(
            """
            SELECT id, title, created_at, boilerplate_text, min_words,
                   total_files, valid_files, total_pairs, flagged_pairs, highest_similarity
            FROM analyses
            WHERE id = ?
            """,
            (analysis_id,),
        ).fetchone()
        if analysis_row is None:
            return None

        analysis = _serialize_analysis_row(analysis_row)

        sub_rows = conn.execute(
            """
            SELECT id, analysis_id, filename, word_count, char_count, sha256_hash, status
            FROM submissions
            WHERE analysis_id = ?
            ORDER BY id ASC
            """,
            (analysis_id,),
        ).fetchall()

        # Count non-empty files per SHA-256 hash to detect duplicate clusters.
        hash_counts: dict[str, int] = {}
        for row in sub_rows:
            if row["status"] != "empty":
                h = row["sha256_hash"]
                hash_counts[h] = hash_counts.get(h, 0) + 1

        duplicate_groups: dict[str, int] = {}
        next_group = 1
        submissions: list[dict[str, Any]] = []
        for row in sub_rows:
            is_dup = row["status"] != "empty" and hash_counts.get(row["sha256_hash"], 0) >= 2
            dup_group: int | None = None
            if is_dup:
                h = row["sha256_hash"]
                if h not in duplicate_groups:
                    duplicate_groups[h] = next_group
                    next_group += 1
                dup_group = duplicate_groups[h]

            submissions.append(
                {
                    "id": row["id"],
                    "analysis_id": row["analysis_id"],
                    "filename": row["filename"],
                    "word_count": row["word_count"],
                    "char_count": row["char_count"],
                    "sha256_hash": row["sha256_hash"],
                    "status": row["status"],
                    "is_duplicate_hash": is_dup,
                    "duplicate_group": dup_group,
                }
            )

        comp_rows = conn.execute(
            """
            SELECT
                c.id,
                c.analysis_id,
                c.file_a_id,
                c.file_b_id,
                sa.filename AS file_a_name,
                sb.filename AS file_b_name,
                sa.word_count AS file_a_word_count,
                sb.word_count AS file_b_word_count,
                sa.sha256_hash AS file_a_hash,
                sb.sha256_hash AS file_b_hash,
                c.similarity_score,
                c.is_exact_duplicate,
                c.matching_blocks_json,
                c.review_status,
                c.teacher_note
            FROM comparisons c
            JOIN submissions sa ON sa.id = c.file_a_id
            JOIN submissions sb ON sb.id = c.file_b_id
            WHERE c.analysis_id = ?
            ORDER BY c.similarity_score DESC, c.is_exact_duplicate DESC, c.id ASC
            """,
            (analysis_id,),
        ).fetchall()

        comparisons: list[dict[str, Any]] = []
        for row in comp_rows:
            blocks = json.loads(row["matching_blocks_json"])
            comparisons.append(
                {
                    "id": row["id"],
                    "analysis_id": row["analysis_id"],
                    "file_a_id": row["file_a_id"],
                    "file_b_id": row["file_b_id"],
                    "file_a_name": row["file_a_name"],
                    "file_b_name": row["file_b_name"],
                    "file_a_word_count": row["file_a_word_count"],
                    "file_b_word_count": row["file_b_word_count"],
                    "file_a_hash": row["file_a_hash"],
                    "file_b_hash": row["file_b_hash"],
                    "similarity_score": row["similarity_score"],
                    "is_exact_duplicate": bool(row["is_exact_duplicate"]),
                    "match_count": len(blocks),
                    "matched_words": sum(int(b.get("word_count", 0)) for b in blocks),
                    "review_status": row["review_status"],
                    "teacher_note": row["teacher_note"],
                }
            )

        notice: str | None = None
        if analysis["valid_files"] < 2:
            notice = (
                f"Only {analysis['valid_files']} valid file(s) met the minimum word threshold "
                f"({analysis['min_words']} words). At least 2 valid files are needed for "
                "pairwise comparison."
            )

        return {
            "analysis_id": analysis["id"],
            "analysis": analysis,
            "submissions": submissions,
            "comparisons": comparisons,
            "notice": notice,
        }
    finally:
        conn.close()


def get_comparison(
    db_path: str | os.PathLike[str],
    comparison_id: int,
) -> dict[str, Any] | None:
    """Return full side-by-side comparison details including raw texts and matching blocks."""
    conn = get_connection(db_path)
    try:
        row = conn.execute(
            """
            SELECT
                c.id,
                c.analysis_id,
                a.title AS analysis_title,
                a.boilerplate_text,
                c.similarity_score,
                c.is_exact_duplicate,
                c.review_status,
                c.teacher_note,
                c.matching_blocks_json,
                sa.id AS file_a_id,
                sa.filename AS file_a_filename,
                sa.word_count AS file_a_word_count,
                sa.char_count AS file_a_char_count,
                sa.sha256_hash AS file_a_sha256_hash,
                sa.raw_text AS file_a_raw_text,
                sb.id AS file_b_id,
                sb.filename AS file_b_filename,
                sb.word_count AS file_b_word_count,
                sb.char_count AS file_b_char_count,
                sb.sha256_hash AS file_b_sha256_hash,
                sb.raw_text AS file_b_raw_text
            FROM comparisons c
            JOIN analyses a ON a.id = c.analysis_id
            JOIN submissions sa ON sa.id = c.file_a_id
            JOIN submissions sb ON sb.id = c.file_b_id
            WHERE c.id = ?
            """,
            (comparison_id,),
        ).fetchone()
        if row is None:
            return None

        return {
            "id": row["id"],
            "analysis_id": row["analysis_id"],
            "analysis_title": row["analysis_title"],
            "boilerplate_text": row["boilerplate_text"],
            "similarity_score": row["similarity_score"],
            "is_exact_duplicate": bool(row["is_exact_duplicate"]),
            "review_status": row["review_status"],
            "teacher_note": row["teacher_note"],
            "matching_blocks": json.loads(row["matching_blocks_json"]),
            "file_a": {
                "id": row["file_a_id"],
                "filename": row["file_a_filename"],
                "word_count": row["file_a_word_count"],
                "char_count": row["file_a_char_count"],
                "sha256_hash": row["file_a_sha256_hash"],
                "raw_text": row["file_a_raw_text"],
            },
            "file_b": {
                "id": row["file_b_id"],
                "filename": row["file_b_filename"],
                "word_count": row["file_b_word_count"],
                "char_count": row["file_b_char_count"],
                "sha256_hash": row["file_b_sha256_hash"],
                "raw_text": row["file_b_raw_text"],
            },
        }
    finally:
        conn.close()


def update_comparison_review(
    db_path: str | os.PathLike[str],
    comparison_id: int,
    review_status: str | None = None,
    teacher_note: str | None = None,
) -> dict[str, Any] | None:
    """Update review_status and/or teacher_note for a comparison and return the updated fields."""
    if review_status is not None and review_status not in VALID_REVIEW_STATUSES:
        raise ValueError(
            f"Invalid review_status {review_status!r}; expected one of {VALID_REVIEW_STATUSES}."
        )

    conn = get_connection(db_path)
    try:
        with conn:
            updates: list[str] = []
            params: list[Any] = []
            if review_status is not None:
                updates.append("review_status = ?")
                params.append(review_status)
            if teacher_note is not None:
                updates.append("teacher_note = ?")
                params.append(teacher_note)

            if updates:
                params.append(comparison_id)
                conn.execute(
                    f"UPDATE comparisons SET {', '.join(updates)} WHERE id = ?",
                    params,
                )

            row = conn.execute(
                """
                SELECT id, analysis_id, review_status, teacher_note
                FROM comparisons
                WHERE id = ?
                """,
                (comparison_id,),
            ).fetchone()
            if row is None:
                return None

            return {
                "id": row["id"],
                "analysis_id": row["analysis_id"],
                "review_status": row["review_status"],
                "teacher_note": row["teacher_note"],
            }
    finally:
        conn.close()


def delete_analysis(db_path: str | os.PathLike[str], analysis_id: int) -> bool:
    """Delete an analysis and its cascaded submissions/comparisons; return True if deleted."""
    conn = get_connection(db_path)
    try:
        with conn:
            cur = conn.execute("DELETE FROM analyses WHERE id = ?", (analysis_id,))
            return cur.rowcount > 0
    finally:
        conn.close()
