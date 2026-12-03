import io
import sys
from pathlib import Path

import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
SAMPLES_DIR = ROOT_DIR / "samples"
sys.path.insert(0, str(ROOT_DIR))

from app import create_app  # noqa: E402


@pytest.fixture
def client(tmp_path):
    """Create a Flask test client backed by an isolated temporary SQLite database."""
    db_file = tmp_path / "test_simicheck.db"
    app = create_app(db_path=str(db_file))
    app.config["TESTING"] = True
    with app.test_client() as test_client:
        yield test_client


def _upload_sample_files(client, filenames, extra_data=None):
    """POST selected sample files from samples/ to /api/analyze."""
    file_tuples = []
    for name in filenames:
        content = (SAMPLES_DIR / name).read_bytes()
        file_tuples.append((io.BytesIO(content), name))

    data = {"files": file_tuples}
    if extra_data:
        data.update(extra_data)

    return client.post("/api/analyze", data=data, content_type="multipart/form-data")


def _pair_filenames(comparison):
    """Extract the sorted pair of filenames from a comparison payload."""
    file_a = comparison.get("file_a")
    file_b = comparison.get("file_b")
    name_a = (
        file_a["filename"]
        if isinstance(file_a, dict)
        else comparison.get("file_a_filename") or comparison.get("file_a_name")
    )
    name_b = (
        file_b["filename"]
        if isinstance(file_b, dict)
        else comparison.get("file_b_filename") or comparison.get("file_b_name")
    )
    return tuple(sorted([name_a, name_b]))


def _find_comparison(comparisons, name_1, name_2):
    """Find a comparison matching the two given filenames regardless of order."""
    target = tuple(sorted([name_1, name_2]))
    for comp in comparisons:
        if _pair_filenames(comp) == target:
            return comp
    raise AssertionError(f"Comparison for {target} not found in {comparisons}")


def test_analyze_six_samples_end_to_end(client):
    """Upload all 6 sample files and verify filtering, pair counts, and similarity ranking."""
    filenames = [
        "student1_original.txt",
        "student2_copied.txt",
        "student3_unrelated.txt",
        "student4_short.txt",
        "student5_empty.txt",
        "student6_shared_intro.txt",
    ]
    resp = _upload_sample_files(client, filenames, extra_data={"title": "Urban Heat Island Essay"})
    assert resp.status_code == 201
    payload = resp.get_json()

    assert payload["analysis"]["total_files"] == 6
    assert payload["analysis"]["valid_files"] == 4
    assert payload["analysis"]["total_pairs"] == 6

    files_by_name = {f["filename"]: f for f in payload["submissions"]}
    assert files_by_name["student4_short.txt"]["status"] == "short"
    assert files_by_name["student5_empty.txt"]["status"] == "empty"

    comparisons = payload["comparisons"]
    assert len(comparisons) == 6

    for comp in comparisons:
        pair = _pair_filenames(comp)
        assert "student4_short.txt" not in pair
        assert "student5_empty.txt" not in pair

    top = comparisons[0]
    assert _pair_filenames(top) == ("student1_original.txt", "student2_copied.txt")
    assert top["similarity_score"] >= 70.0
    assert top["match_count"] >= 1

    unrelated = _find_comparison(comparisons, "student1_original.txt", "student3_unrelated.txt")
    assert unrelated["similarity_score"] < 25.0


def test_boilerplate_filtering_reduces_shared_intro_score(client):
    """Verify boilerplate removal lowers similarity and eliminates shared intro matching blocks."""
    pair_files = ["student1_original.txt", "student6_shared_intro.txt"]

    resp_plain = _upload_sample_files(client, pair_files)
    assert resp_plain.status_code == 201
    comp_plain = resp_plain.get_json()["comparisons"][0]
    score_without_boilerplate = comp_plain["similarity_score"]
    detail_plain = client.get(f"/api/comparisons/{comp_plain['id']}").get_json()
    assert len(detail_plain["matching_blocks"]) >= 1

    shared_intro = (SAMPLES_DIR / "student1_original.txt").read_text(encoding="utf-8").split("\n\n")[0]
    resp_bp = _upload_sample_files(client, pair_files, extra_data={"boilerplate": shared_intro})
    assert resp_bp.status_code == 201
    comp_bp = resp_bp.get_json()["comparisons"][0]
    score_with_boilerplate = comp_bp["similarity_score"]
    detail_bp = client.get(f"/api/comparisons/{comp_bp['id']}").get_json()

    assert score_with_boilerplate < score_without_boilerplate
    assert len(detail_bp["matching_blocks"]) < len(detail_plain["matching_blocks"])
    shared_lower = shared_intro.lower()
    for block in detail_bp["matching_blocks"]:
        matched_text = (block.get("excerpt") or "").lower()
        assert not matched_text or matched_text not in shared_lower


def test_exact_duplicate_sha256(client):
    """Verify identical file contents are flagged as exact SHA-256 duplicates with 100.0% score."""
    identical_text = (
        b"Atmospheric carbon dioxide concentrations continue to climb across global monitoring "
        b"stations as fossil fuel combustion and land-use changes outpace natural oceanic and "
        b"terrestrial carbon sinks across every measured hemisphere."
    )
    resp = client.post(
        "/api/analyze",
        data={
            "files": [
                (io.BytesIO(identical_text), "dup_a.txt"),
                (io.BytesIO(identical_text), "dup_b.txt"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert resp.status_code == 201
    comparisons = resp.get_json()["comparisons"]
    assert len(comparisons) == 1
    assert comparisons[0]["is_exact_duplicate"] is True
    assert comparisons[0]["similarity_score"] == 100.0


def test_edge_cases_and_validation(client):
    """Verify <2 valid files, stop-words-only docs, invalid UTF-8, XSS text, and 400/404 errors."""
    # 1. Fewer than 2 valid files (1 valid + 1 short + 1 empty)
    resp_few = _upload_sample_files(
        client,
        ["student1_original.txt", "student4_short.txt", "student5_empty.txt"],
    )
    assert resp_few.status_code == 201
    few_json = resp_few.get_json()
    assert few_json["analysis"]["total_pairs"] == 0
    assert few_json.get("notice")

    # 2. Stop-words-only 30-word document vs normal document (no empty vocabulary crash)
    stop_words_doc = (
        b"the and of to in a is that for on with as by at from or it be are was "
        b"were this an which have had not but what all"
    )
    normal_doc = (SAMPLES_DIR / "student1_original.txt").read_bytes()
    resp_stop = client.post(
        "/api/analyze",
        data={
            "files": [
                (io.BytesIO(stop_words_doc), "stopwords.txt"),
                (io.BytesIO(normal_doc), "normal.txt"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert resp_stop.status_code == 201
    assert resp_stop.get_json()["analysis"]["total_pairs"] == 1

    # 3. Invalid UTF-8 bytes decoded safely without UnicodeDecodeError
    bad_utf8 = b"\xff\xfeHello world " + b"word " * 25
    resp_utf8 = client.post(
        "/api/analyze",
        data={
            "files": [
                (io.BytesIO(bad_utf8), "bad_utf8.txt"),
                (io.BytesIO(normal_doc), "normal.txt"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert resp_utf8.status_code == 201

    # 4. XSS payload stored verbatim in raw_text without executing or crashing
    xss_bytes = (
        b"<script>alert('xss')</script> " + b"academic essay content " * 15
    )
    resp_xss = client.post(
        "/api/analyze",
        data={
            "files": [
                (io.BytesIO(xss_bytes), "xss_essay.txt"),
                (io.BytesIO(normal_doc), "normal.txt"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert resp_xss.status_code == 201
    comp_id = resp_xss.get_json()["comparisons"][0]["id"]
    comp_detail = client.get(f"/api/comparisons/{comp_id}")
    assert comp_detail.status_code == 200
    detail_json = comp_detail.get_json()
    raw_texts = [detail_json["file_a"]["raw_text"], detail_json["file_b"]["raw_text"]]
    assert any("<script>alert('xss')</script>" in rt for rt in raw_texts)

    # 5. Non-.txt file upload returns 400 JSON error
    resp_bad_ext = client.post(
        "/api/analyze",
        data={
            "files": [
                (io.BytesIO(normal_doc), "essay.pdf"),
                (io.BytesIO(normal_doc), "normal.txt"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert resp_bad_ext.status_code == 400
    assert resp_bad_ext.content_type.startswith("application/json")
    assert resp_bad_ext.get_json() is not None

    # 6. Missing analysis/comparison IDs return 404 JSON error
    resp_404_analysis = client.get("/api/analyses/999999")
    assert resp_404_analysis.status_code == 404
    assert resp_404_analysis.content_type.startswith("application/json")

    resp_404_comp = client.get("/api/comparisons/999999")
    assert resp_404_comp.status_code == 404
    assert resp_404_comp.content_type.startswith("application/json")


def test_persistence_review_csv_and_delete(client):
    """Verify listing, detail retrieval, review PATCH, CSV formula neutralization, and cascade DELETE."""
    resp = _upload_sample_files(
        client,
        ["student1_original.txt", "student2_copied.txt", "student3_unrelated.txt"],
        extra_data={"title": "Persistence Test Run"},
    )
    assert resp.status_code == 201
    created = resp.get_json()
    analysis_id = created["analysis_id"]
    comp_id = created["comparisons"][0]["id"]

    # List analyses
    resp_list = client.get("/api/analyses")
    assert resp_list.status_code == 200
    analyses_list = resp_list.get_json()
    if isinstance(analyses_list, dict) and "analyses" in analyses_list:
        analyses_list = analyses_list["analyses"]
    assert any(item["id"] == analysis_id for item in analyses_list)

    # Fetch analysis detail
    resp_analysis = client.get(f"/api/analyses/{analysis_id}")
    assert resp_analysis.status_code == 200
    assert resp_analysis.get_json()["analysis_id"] == analysis_id

    # Fetch comparison detail with full raw_text
    resp_comp = client.get(f"/api/comparisons/{comp_id}")
    assert resp_comp.status_code == 200
    comp_data = resp_comp.get_json()
    assert comp_data["file_a"]["raw_text"]
    assert comp_data["file_b"]["raw_text"]

    # PATCH review status and note with formula-injection attempt
    note = "=CMD|'/C calc'!A0 copied paragraph"
    resp_patch = client.patch(
        f"/api/comparisons/{comp_id}",
        json={"review_status": "flagged", "teacher_note": note},
    )
    assert resp_patch.status_code == 200

    # Verify persistence on subsequent GETs
    comp_after = client.get(f"/api/comparisons/{comp_id}").get_json()
    assert comp_after["review_status"] == "flagged"
    assert comp_after["teacher_note"] == note

    analysis_after = client.get(f"/api/analyses/{analysis_id}").get_json()
    matched_comp = next(c for c in analysis_after["comparisons"] if c["id"] == comp_id)
    assert matched_comp["review_status"] == "flagged"
    assert matched_comp["teacher_note"] == note

    # Export CSV and check formula neutralization
    resp_csv = client.get(f"/api/analyses/{analysis_id}/export")
    assert resp_csv.status_code == 200
    assert "text/csv" in resp_csv.content_type
    csv_text = resp_csv.get_data(as_text=True)
    assert "flagged" in csv_text
    assert "'=CMD" in csv_text

    # Delete analysis and verify cascade delete
    resp_del = client.delete(f"/api/analyses/{analysis_id}")
    assert resp_del.status_code == 200

    assert client.get(f"/api/analyses/{analysis_id}").status_code == 404
    assert client.get(f"/api/comparisons/{comp_id}").status_code == 404
