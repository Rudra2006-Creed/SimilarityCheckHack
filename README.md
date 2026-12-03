# SimiCheck — Assignment Similarity Detector

SimiCheck is a local Flask web application and REST API for detecting lexical similarity and exact duplicates across batches of plain-text (`.txt`) student submissions. It combines SHA-256 hashing, optional boilerplate stripping, TF-IDF cosine similarity, and contiguous passage diffing, backed by SQLite persistence and a review workbench UI.

---

## Features

- **Batch `.txt` Upload:** Upload multiple plain-text files at once (up to 16 MB per batch) with automatic filename sanitization and deduplication.
- **Submission Filtering:** Automatically classifies files as `valid`, `short`, or `empty` based on a configurable minimum word threshold (`min_words`, default `20`, range `1`–`10000`).
- **Exact Duplicate Detection:** Computes SHA-256 digests over whitespace-normalized text to flag identical submissions (`100.0%`).
- **Boilerplate Removal:** Strips shared prompts, headers, or starter text (full text, lines, and sentences) before scoring and passage matching.
- **TF-IDF Cosine Similarity:** Computes pairwise similarity scores (`0.0%`–`100.0%`) using `scikit-learn` (`TfidfVectorizer` + `cosine_similarity`), flagging pairs at `>= 50.0%` or exact duplicates.
- **Matched Passage Inspection:** Uses `difflib.SequenceMatcher` to extract contiguous non-boilerplate word-sequence matches (4+ words) with character offsets and excerpts.
- **Teacher Review & Persistence:** Stores batches, submissions, and comparisons in SQLite (`simicheck.db`) with review statuses (`unreviewed`, `flagged`, `cleared`) and teacher notes.
- **CSV Export:** Exports ranked pairwise results to CSV with formula-injection neutralization.

---

## Tech Stack

- **Backend:** Python, Flask (`>=3.0.0`), Werkzeug (`>=3.0.0`)
- **Similarity Engine:** `scikit-learn` (`>=1.5.0`), `numpy`, Python `difflib` & `hashlib`
- **Database:** SQLite (`sqlite3`)
- **Frontend:** Vanilla HTML, CSS, and JavaScript

---

## Project Structure

```text
similarity-detector/
├── app.py                   # Flask app factory, REST API endpoints, CSV export, error handlers
├── similarity_engine.py     # Decoding, SHA-256 hashing, boilerplate removal, TF-IDF & block diffing
├── database.py              # SQLite schema, CRUD operations, and review persistence
├── requirements.txt         # Python dependencies
├── templates/
│   └── index.html           # Review workbench UI
├── static/
│   ├── script.js            # Client-side state, upload queue, filtering/sorting, XSS escaping
│   └── style.css            # Workbench styling
├── samples/                 # Sample .txt submissions for testing and demos
│   ├── student1_original.txt
│   ├── student2_copied.txt
│   ├── student3_unrelated.txt
│   ├── student4_short.txt
│   ├── student5_empty.txt
│   └── student6_shared_intro.txt
└── tests/
    └── test_simicheck.py    # End-to-end API and engine tests
```

---

## Getting Started

### 1. Create and activate a virtual environment

```bash
python -m venv .venv
```

On Windows (PowerShell):
```powershell
.\.venv\Scripts\Activate.ps1
```

On macOS / Linux:
```bash
source .venv/bin/activate
```

### 2. Install dependencies

```bash
pip install -r requirements.txt
```

### 3. Run the application

```bash
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000) in your browser.

---

## Running Tests

```bash
pytest
```

The test suite in `tests/test_simicheck.py` uses isolated temporary SQLite databases and sample files from `samples/` to verify end-to-end scoring, boilerplate filtering, exact duplicate detection, input validation, review updates, CSV export, and deletion.

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Render the SimiCheck web UI |
| `POST` | `/api/analyze` | Analyze a batch of `.txt` files (`files`, optional `title`, `boilerplate`, `min_words`) |
| `GET` | `/api/analyses` | List all saved analysis batches |
| `GET` | `/api/analyses/<analysis_id>` | Get full details, submissions, and comparisons for a batch |
| `DELETE` | `/api/analyses/<analysis_id>` | Delete a saved analysis batch |
| `GET` | `/api/analyses/<analysis_id>/export` | Download ranked comparison results as CSV |
| `GET` | `/api/comparisons/<comparison_id>` | Get comparison details and `matching_blocks` |
| `PATCH` | `/api/comparisons/<comparison_id>` | Update `review_status` (`unreviewed`, `flagged`, `cleared`) and/or `teacher_note` |
