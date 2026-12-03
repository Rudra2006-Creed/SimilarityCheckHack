"""Flask web application and REST API for SimiCheck — Assignment Similarity Detector."""

from __future__ import annotations

import csv
import io
import os
from datetime import datetime, timezone
from typing import Any

from flask import Flask, Response, jsonify, render_template, request
from werkzeug.utils import secure_filename

from database import (
    DEFAULT_DB_PATH,
    VALID_REVIEW_STATUSES,
    create_analysis,
    delete_analysis,
    get_analysis,
    get_comparison,
    init_db,
    list_analyses,
    update_comparison_review,
)
from similarity_engine import analyze_submissions

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _sanitize_filename(raw_name: str) -> str:
    """Sanitize an uploaded filename with secure_filename and ensure a valid .txt name."""
    cleaned = secure_filename(raw_name)
    if not cleaned or not cleaned.lower().endswith(".txt"):
        return "submission.txt"
    return cleaned


def _deduplicate_filename(name: str, used_names: set[str]) -> str:
    """Append an incrementing suffix when a batch contains duplicate filenames."""
    if name not in used_names:
        used_names.add(name)
        return name

    stem, ext = os.path.splitext(name)
    counter = 2
    while True:
        candidate = f"{stem} ({counter}){ext}"
        if candidate not in used_names:
            used_names.add(candidate)
            return candidate
        counter += 1


def _sanitize_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection prefixes in string CSV cells."""
    if isinstance(value, str) and value and value[0] in _CSV_FORMULA_PREFIXES:
        return "'" + value
    return value


def _api_error(message: str, status_code: int) -> tuple[Response, int]:
    """Return a consistent JSON error payload."""
    return jsonify({"error": message}), status_code


def create_app(db_path: str | None = None) -> Flask:
    """Create and configure the SimiCheck Flask application."""
    app = Flask(__name__)
    resolved_db_path = db_path if db_path is not None else DEFAULT_DB_PATH
    app.config["DB_PATH"] = resolved_db_path
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024

    init_db(resolved_db_path)

    @app.errorhandler(400)
    def handle_bad_request(err: Any) -> Any:
        if request.path.startswith("/api/"):
            description = getattr(err, "description", None) or "Bad request."
            return _api_error(str(description), 400)
        return err

    @app.errorhandler(404)
    def handle_not_found(err: Any) -> Any:
        if request.path.startswith("/api/"):
            return _api_error("Resource not found.", 404)
        return err

    @app.errorhandler(405)
    def handle_method_not_allowed(err: Any) -> Any:
        if request.path.startswith("/api/"):
            return _api_error("Method not allowed.", 405)
        return err

    @app.errorhandler(413)
    def handle_payload_too_large(err: Any) -> Any:
        if request.path.startswith("/api/"):
            return _api_error("Upload exceeds the 16 MB maximum batch size limit.", 413)
        return err

    @app.errorhandler(500)
    def handle_internal_error(err: Any) -> Any:
        if request.path.startswith("/api/"):
            return _api_error("Internal server error.", 500)
        return "Internal Server Error", 500

    @app.get("/")
    def index() -> str:
        return render_template("index.html")

    @app.post("/api/analyze")
    def analyze_batch() -> tuple[Response, int]:
        uploaded_files = [
            f
            for f in request.files.getlist("files")
            if f is not None and (f.filename or "").strip()
        ]
        if not uploaded_files:
            return _api_error("Please upload at least one .txt file.", 400)

        raw_min_words = request.form.get("min_words")
        if raw_min_words is None or not raw_min_words.strip():
            min_words = 20
        else:
            try:
                min_words = int(raw_min_words.strip())
            except ValueError:
                return _api_error("min_words must be an integer between 1 and 10000.", 400)
            if not (1 <= min_words <= 10000):
                return _api_error("min_words must be an integer between 1 and 10000.", 400)

        used_names: set[str] = set()
        files_input: list[tuple[str, bytes]] = []
        for file_storage in uploaded_files:
            original_name = (file_storage.filename or "").strip()
            _, ext = os.path.splitext(original_name)
            if ext.lower() != ".txt":
                return _api_error(
                    f"Only .txt files are allowed (invalid file: '{original_name}').",
                    400,
                )

            safe_name = _deduplicate_filename(_sanitize_filename(original_name), used_names)
            raw_bytes = file_storage.read()
            files_input.append((safe_name, raw_bytes))

        boilerplate = request.form.get("boilerplate", "")
        title = (request.form.get("title") or "").strip()
        if not title:
            timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
            title = f"Batch ({len(files_input)} files) \u2014 {timestamp}"

        result = analyze_submissions(
            files_input,
            boilerplate=boilerplate,
            min_words=min_words,
        )

        db_target = app.config["DB_PATH"]
        analysis_id = create_analysis(
            db_target,
            title,
            boilerplate,
            min_words,
            result["submissions"],
            result["comparisons"],
            result["summary"],
        )
        payload = get_analysis(db_target, analysis_id)
        return jsonify(payload), 201

    @app.get("/api/analyses")
    def get_analyses_list() -> tuple[Response, int]:
        analyses = list_analyses(app.config["DB_PATH"])
        return jsonify({"analyses": analyses}), 200

    @app.get("/api/analyses/<int:analysis_id>")
    def get_analysis_detail(analysis_id: int) -> tuple[Response, int]:
        payload = get_analysis(app.config["DB_PATH"], analysis_id)
        if payload is None:
            return _api_error(f"Analysis {analysis_id} not found.", 404)
        return jsonify(payload), 200

    @app.get("/api/comparisons/<int:comparison_id>")
    def get_comparison_detail(comparison_id: int) -> tuple[Response, int]:
        payload = get_comparison(app.config["DB_PATH"], comparison_id)
        if payload is None:
            return _api_error(f"Comparison {comparison_id} not found.", 404)
        return jsonify(payload), 200

    @app.patch("/api/comparisons/<int:comparison_id>")
    def patch_comparison_review(comparison_id: int) -> tuple[Response, int]:
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return _api_error("Request body must be a valid JSON object.", 400)

        has_status = "review_status" in data
        has_note = "teacher_note" in data
        if not has_status and not has_note:
            return _api_error(
                "At least one of 'review_status' or 'teacher_note' must be provided.",
                400,
            )

        review_status: str | None = None
        if has_status:
            raw_status = data["review_status"]
            if not isinstance(raw_status, str) or raw_status not in VALID_REVIEW_STATUSES:
                return _api_error(
                    f"review_status must be one of {VALID_REVIEW_STATUSES}.",
                    400,
                )
            review_status = raw_status

        teacher_note: str | None = None
        if has_note:
            raw_note = data["teacher_note"]
            if raw_note is not None:
                if not isinstance(raw_note, str):
                    return _api_error("teacher_note must be a string.", 400)
                teacher_note = raw_note

        if review_status is None and teacher_note is None:
            return _api_error(
                "At least one of 'review_status' or 'teacher_note' must have a non-null value.",
                400,
            )

        try:
            updated = update_comparison_review(
                app.config["DB_PATH"],
                comparison_id,
                review_status=review_status,
                teacher_note=teacher_note,
            )
        except ValueError as exc:
            return _api_error(str(exc), 400)

        if updated is None:
            return _api_error(f"Comparison {comparison_id} not found.", 404)
        return jsonify(updated), 200

    @app.delete("/api/analyses/<int:analysis_id>")
    def delete_analysis_record(analysis_id: int) -> tuple[Response, int]:
        deleted = delete_analysis(app.config["DB_PATH"], analysis_id)
        if not deleted:
            return _api_error(f"Analysis {analysis_id} not found.", 404)
        return jsonify({"deleted": True, "id": analysis_id}), 200

    @app.get("/api/analyses/<int:analysis_id>/export")
    def export_analysis_csv(analysis_id: int) -> Response | tuple[Response, int]:
        analysis_data = get_analysis(app.config["DB_PATH"], analysis_id)
        if analysis_data is None:
            return _api_error(f"Analysis {analysis_id} not found.", 404)

        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(
            [
                "Rank",
                "File A",
                "File B",
                "Similarity (%)",
                "Exact Duplicate",
                "Matched Passages",
                "Matched Words",
                "Review Status",
                "Teacher Note",
                "File A SHA-256 (8)",
                "File B SHA-256 (8)",
            ]
        )

        for rank, comp in enumerate(analysis_data["comparisons"], start=1):
            row = [
                rank,
                comp["file_a_name"],
                comp["file_b_name"],
                f"{comp['similarity_score']:.1f}",
                "Yes" if comp["is_exact_duplicate"] else "No",
                comp["match_count"],
                comp["matched_words"],
                comp["review_status"],
                comp["teacher_note"],
                comp["file_a_hash"][:8],
                comp["file_b_hash"][:8],
            ]
            writer.writerow([_sanitize_csv_cell(cell) for cell in row])

        return Response(
            buffer.getvalue(),
            status=200,
            headers={
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": f'attachment; filename="simicheck-analysis-{analysis_id}.csv"',
            },
        )

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
