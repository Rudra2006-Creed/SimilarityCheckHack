(() => {
  'use strict';

  /**
   * Strictly escapes HTML special characters so untrusted submission text,
   * filenames, and notes can never execute markup or scripts.
   */
  function escapeHtml(str) {
    if (str === null || str === undefined) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const state = {
    analyses: [],
    currentAnalysisId: null,
    currentAnalysisData: null,
    queuedFiles: [],
    filterQuery: '',
    filterMode: 'all',
    sortField: 'similarity',
    sortDirection: 'desc',
    currentComparison: null,
    selectedReviewStatus: 'Unreviewed',
    activeMatchIndex: null,
    lastFocusedElement: null,
    isAnalyzing: false,
    isSavingReview: false,
  };

  // DOM References
  const els = {
    historySelect: document.getElementById('history-select'),
    deleteAnalysisBtn: document.getElementById('delete-analysis-btn'),
    toggleUploadBtn: document.getElementById('toggle-upload-btn'),
    toggleUploadLabel: document.getElementById('toggle-upload-label'),
    exportCsvBtn: document.getElementById('export-csv-btn'),
    workbench: document.getElementById('workbench'),

    uploadPanel: document.getElementById('upload-panel'),
    uploadForm: document.getElementById('upload-form'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    queuedFilesWrap: document.getElementById('queued-files-wrap'),
    queuedCount: document.getElementById('queued-count'),
    queuedFilesList: document.getElementById('queued-files-list'),
    clearFilesBtn: document.getElementById('clear-files-btn'),
    analysisTitleInput: document.getElementById('analysis-title'),
    minWordsInput: document.getElementById('min-words'),
    boilerplateInput: document.getElementById('boilerplate-input'),
    uploadError: document.getElementById('upload-error'),
    runAnalysisBtn: document.getElementById('run-analysis-btn'),
    runBtnSpinner: document.getElementById('run-btn-spinner'),
    runBtnLabel: document.getElementById('run-btn-label'),
    loadSamplesBtn: document.getElementById('load-samples-btn'),

    emptyWorkspace: document.getElementById('empty-workspace'),
    analysisWorkspace: document.getElementById('analysis-workspace'),
    analysisHeaderTitle: document.getElementById('analysis-header-title'),
    analysisHeaderMeta: document.getElementById('analysis-header-meta'),

    metricFiles: document.getElementById('metric-files'),
    metricPairs: document.getElementById('metric-pairs'),
    metricFlagged: document.getElementById('metric-flagged'),
    metricHighest: document.getElementById('metric-highest'),

    healthValid: document.getElementById('health-valid'),
    healthDuplicates: document.getElementById('health-duplicates'),
    healthShort: document.getElementById('health-short'),
    healthEmpty: document.getElementById('health-empty'),
    analysisNotice: document.getElementById('analysis-notice'),
    submissionsTotalCount: document.getElementById('submissions-total-count'),
    submissionsList: document.getElementById('submissions-list'),

    resultsCountLabel: document.getElementById('results-count-label'),
    searchInput: document.getElementById('search-input'),
    filterPills: document.getElementById('filter-pills'),
    sortButtons: document.querySelectorAll('.sort-btn'),
    comparisonsTbody: document.getElementById('comparisons-tbody'),
    tableEmptyState: document.getElementById('table-empty-state'),
    tableEmptyMessage: document.getElementById('table-empty-message'),

    diffModal: document.getElementById('diff-modal'),
    diffModalTitle: document.getElementById('diff-modal-title'),
    diffModalScore: document.getElementById('diff-modal-score'),
    diffModalDupBadge: document.getElementById('diff-modal-dup-badge'),
    diffModalBoilerplateBadge: document.getElementById('diff-modal-boilerplate-badge'),
    diffModalSubtitle: document.getElementById('diff-modal-subtitle'),
    diffCloseBtn: document.getElementById('diff-close-btn'),
    diffMatchStrip: document.getElementById('diff-match-strip'),
    diffModalStatus: document.getElementById('diff-modal-status'),
    diffFileAName: document.getElementById('diff-file-a-name'),
    diffFileAMeta: document.getElementById('diff-file-a-meta'),
    diffFileABody: document.getElementById('diff-file-a-body'),
    diffFileBName: document.getElementById('diff-file-b-name'),
    diffFileBMeta: document.getElementById('diff-file-b-meta'),
    diffFileBBody: document.getElementById('diff-file-b-body'),

    reviewStatusGroup: document.getElementById('review-status-group'),
    teacherNoteInput: document.getElementById('teacher-note-input'),
    saveReviewBtn: document.getElementById('save-review-btn'),
    reviewSaveStatus: document.getElementById('review-save-status'),
  };

  // Formatting & Normalization Helpers
  function formatBytes(bytes) {
    const num = Number(bytes);
    if (!Number.isFinite(num) || num < 0) return '0 B';
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatPercent(score) {
    const num = Number(score);
    if (!Number.isFinite(num)) return '0.0%';
    return `${num.toFixed(1)}%`;
  }

  function formatTimestamp(ts) {
    if (!ts) return '';
    const normalized = typeof ts === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(ts)
      ? ts.replace(' ', 'T') + 'Z'
      : ts;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) {
      return String(ts);
    }
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function shortHash(hash) {
    if (!hash) return '--------';
    return String(hash).slice(0, 8);
  }

  function getSeverityTier(score, isExactDup) {
    const num = Number(score);
    if (Boolean(isExactDup) || num >= 75) return 'high';
    if (num >= 40) return 'moderate';
    return 'low';
  }

  function normalizeReviewStatus(status) {
    const lower = String(status || 'Unreviewed').trim().toLowerCase();
    if (lower === 'flagged') return 'Flagged';
    if (lower === 'cleared') return 'Cleared';
    return 'Unreviewed';
  }

  function getStatusBadgeClass(status) {
    const norm = normalizeReviewStatus(status);
    if (norm === 'Flagged') return 'badge-high';
    if (norm === 'Cleared') return 'badge-cleared';
    return 'badge-low';
  }

  function getScoreBadgeClass(score, isExactDup) {
    const tier = getSeverityTier(score, isExactDup);
    if (tier === 'high') return 'badge-high';
    if (tier === 'moderate') return 'badge-moderate';
    return 'badge-low';
  }

  function getComparisonFileNames(comp) {
    const aName = comp.file_a_name ?? comp.file_a?.filename ?? 'File A';
    const bName = comp.file_b_name ?? comp.file_b?.filename ?? 'File B';
    return { aName, bName };
  }

  function getComparisonCounts(comp) {
    const blocks = Array.isArray(comp.matching_blocks) ? comp.matching_blocks : null;
    const blockCount = Number(
      comp.matched_block_count ??
      comp.match_count ??
      comp.matching_blocks_count ??
      comp.matched_passages ??
      (blocks ? blocks.length : 0)
    ) || 0;

    const computedWords = blocks
      ? blocks.reduce((sum, b) => sum + (Number(b.word_count) || 0), 0)
      : 0;
    const wordCount = Number(
      comp.matched_word_count ??
      comp.matched_words ??
      computedWords
    ) || 0;

    return { blockCount, wordCount };
  }

  async function parseErrorResponse(response, fallback) {
    try {
      const text = await response.text();
      if (!text) return fallback;
      try {
        const parsed = JSON.parse(text);
        return parsed.error || parsed.message || parsed.detail || fallback;
      } catch {
        return text;
      }
    } catch {
      return fallback;
    }
  }

  // Upload Panel & File Queue
  function setUploadPanelOpen(open) {
    if (els.workbench) {
      els.workbench.classList.toggle('is-upload-open', open);
    }
    els.uploadPanel.hidden = !open;
    els.toggleUploadBtn.setAttribute('aria-expanded', String(open));
    els.toggleUploadLabel.textContent = open ? 'Hide upload' : 'New batch';
  }

  function showUploadError(message) {
    els.uploadError.textContent = message;
    els.uploadError.hidden = false;
  }

  function clearUploadError() {
    els.uploadError.textContent = '';
    els.uploadError.hidden = true;
  }

  function addFilesToQueue(fileList) {
    if (!fileList || fileList.length === 0) return;
    clearUploadError();

    const rejected = [];
    for (const file of Array.from(fileList)) {
      if (!file.name.toLowerCase().endsWith('.txt')) {
        rejected.push(file.name);
        continue;
      }
      const exists = state.queuedFiles.some(
        (existing) =>
          existing.name === file.name &&
          existing.size === file.size &&
          existing.lastModified === file.lastModified
      );
      if (!exists) {
        state.queuedFiles.push(file);
      }
    }

    if (rejected.length > 0) {
      showUploadError(`Only plain-text (.txt) files are accepted. Skipped: ${rejected.join(', ')}`);
    }

    renderQueuedFiles();
  }

  function removeQueuedFile(index) {
    state.queuedFiles.splice(index, 1);
    renderQueuedFiles();
  }

  function renderQueuedFiles() {
    const count = state.queuedFiles.length;
    els.queuedCount.textContent = String(count);
    els.queuedFilesWrap.hidden = count === 0;
    els.queuedFilesList.innerHTML = '';

    state.queuedFiles.forEach((file, index) => {
      const li = document.createElement('li');
      li.className = 'queued-file-item';

      const meta = document.createElement('div');
      meta.className = 'queued-file-meta';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'queued-file-name';
      nameSpan.textContent = file.name;
      nameSpan.title = file.name;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'queued-file-size';
      sizeSpan.textContent = formatBytes(file.size);

      meta.appendChild(nameSpan);
      meta.appendChild(sizeSpan);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'queued-file-remove';
      removeBtn.setAttribute('aria-label', `Remove ${file.name}`);
      removeBtn.title = `Remove ${file.name}`;
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => removeQueuedFile(index));

      li.appendChild(meta);
      li.appendChild(removeBtn);
      els.queuedFilesList.appendChild(li);
    });
  }

  function setAnalyzingState(loading) {
    state.isAnalyzing = loading;
    els.runAnalysisBtn.disabled = loading;
    els.runBtnSpinner.hidden = !loading;
    els.runBtnLabel.textContent = loading ? 'Comparing submissions...' : 'Compare submissions';
  }

  async function handleUploadSubmit(event) {
    event.preventDefault();
    if (state.isAnalyzing) return;
    clearUploadError();

    if (state.queuedFiles.length === 0) {
      showUploadError('Please select or drop at least one .txt submission file before running analysis.');
      return;
    }

    const rawMinWords = Number.parseInt(els.minWordsInput.value, 10);
    if (!Number.isFinite(rawMinWords) || rawMinWords < 1) {
      showUploadError('Min Word Threshold must be a whole number of at least 1.');
      return;
    }

    setAnalyzingState(true);
    try {
      const data = await window.SimiCheckEngine.createAndSaveAnalysis({
        files: state.queuedFiles,
        title: els.analysisTitleInput.value.trim(),
        boilerplate: els.boilerplateInput.value,
        minWords: rawMinWords,
      });

      // Clear upload form after successful submission
      state.queuedFiles = [];
      renderQueuedFiles();
      els.analysisTitleInput.value = '';
      els.boilerplateInput.value = '';
      els.minWordsInput.value = '20';
      setUploadPanelOpen(false);

      applyLoadedAnalysis(data, true);
      await fetchAnalysesList(state.currentAnalysisId, false);
    } catch (err) {
      showUploadError(err?.message || 'Unable to analyze the selected files.');
    } finally {
      setAnalyzingState(false);
    }
  }

  async function handleLoadSampleEssays() {
    if (state.isAnalyzing) return;
    clearUploadError();
    const sampleNames = [
      'student1_original.txt',
      'student2_copied.txt',
      'student3_unrelated.txt',
      'student4_short.txt',
      'student5_empty.txt',
      'student6_shared_intro.txt',
    ];
    if (els.loadSamplesBtn) els.loadSamplesBtn.disabled = true;
    try {
      const loadedFiles = [];
      for (const name of sampleNames) {
        const res = await fetch(`./samples/${name}`);
        if (!res.ok) throw new Error(`Could not load sample file: ${name}`);
        const text = await res.text();
        loadedFiles.push(new File([text], name, { type: 'text/plain' }));
      }
      state.queuedFiles = loadedFiles;
      renderQueuedFiles();
      if (!els.analysisTitleInput.value.trim()) {
        els.analysisTitleInput.value = 'Sample Urban Heat Island Batch';
      }
      await handleUploadSubmit(new Event('submit'));
    } catch (err) {
      showUploadError(err?.message || 'Unable to load sample files.');
    } finally {
      if (els.loadSamplesBtn) els.loadSamplesBtn.disabled = false;
    }
  }

  // Session History, Load, Delete & Export
  function updateTopBarControls() {
    const hasCurrent = state.currentAnalysisId !== null && state.currentAnalysisId !== undefined;
    els.deleteAnalysisBtn.disabled = !hasCurrent;
    els.exportCsvBtn.disabled = !hasCurrent;
  }

  function renderHistorySelect(selectedId) {
    els.historySelect.innerHTML = '';

    if (state.analyses.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No saved batches';
      els.historySelect.appendChild(opt);
      els.historySelect.disabled = true;
      return;
    }

    els.historySelect.disabled = false;
    state.analyses.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = String(item.id);
      const title = item.title || `Analysis #${item.id}`;
      const dateStr = formatTimestamp(item.created_at);
      const countStr = `${item.total_files ?? 0} files`;
      const fullLabel = dateStr ? `${title} (${countStr}, ${dateStr})` : `${title} (${countStr})`;
      const compactTitle = title.length > 34 ? `${title.slice(0, 31).trimEnd()}…` : title;
      opt.textContent = title.toLowerCase().includes('files')
        ? compactTitle
        : `${compactTitle} (${countStr})`;
      opt.title = fullLabel;
      if (selectedId !== null && Number(selectedId) === Number(item.id)) {
        opt.selected = true;
      }
      els.historySelect.appendChild(opt);
    });
  }

  async function fetchAnalysesList(preferredId = null, shouldLoad = true) {
    try {
      state.analyses = window.SimiCheckEngine.listAnalyses();

      if (state.analyses.length === 0) {
        state.currentAnalysisId = null;
        state.currentAnalysisData = null;
        renderHistorySelect(null);
        updateTopBarControls();
        els.analysisWorkspace.hidden = true;
        els.emptyWorkspace.hidden = false;
        setUploadPanelOpen(true);
        return;
      }

      const target = preferredId !== null
        ? state.analyses.find((a) => Number(a.id) === Number(preferredId))
        : state.analyses[0];
      const targetId = target ? target.id : state.analyses[0].id;

      renderHistorySelect(targetId);

      if (shouldLoad) {
        await loadAnalysis(targetId);
        setUploadPanelOpen(false);
      } else {
        updateTopBarControls();
      }
    } catch {
      renderHistorySelect(null);
      updateTopBarControls();
    }
  }

  async function loadAnalysis(analysisId) {
    if (!analysisId) return;
    try {
      const data = window.SimiCheckEngine.getAnalysis(analysisId);
      if (!data) {
        showUploadError(`Analysis #${analysisId} was not found.`);
        return;
      }
      applyLoadedAnalysis(data, true);
      renderHistorySelect(state.currentAnalysisId);
    } catch {
      showUploadError('Unable to retrieve the selected analysis from browser storage.');
    }
  }

  async function handleDeleteCurrentAnalysis() {
    if (!state.currentAnalysisId) return;
    const title = state.currentAnalysisData?.analysis?.title || `Analysis #${state.currentAnalysisId}`;
    const confirmed = window.confirm(
      `Delete "${title}"? This will remove all submissions and comparison results for this session.`
    );
    if (!confirmed) return;

    els.deleteAnalysisBtn.disabled = true;
    try {
      window.SimiCheckEngine.deleteAnalysis(state.currentAnalysisId);
      await fetchAnalysesList(null, true);
    } catch {
      showUploadError('Error while deleting analysis.');
      updateTopBarControls();
    }
  }

  function handleExportCsv() {
    if (!state.currentAnalysisId) return;
    const csvContent = window.SimiCheckEngine.buildCsv(state.currentAnalysisId);
    if (!csvContent) return;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `simicheck-analysis-${state.currentAnalysisId}.csv`);
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Analysis Workspace Rendering
  function resetTableFilters() {
    state.filterQuery = '';
    state.filterMode = 'all';
    state.sortField = 'similarity';
    state.sortDirection = 'desc';
    els.searchInput.value = '';
    updateFilterPillsUI();
  }

  function applyLoadedAnalysis(data, resetControls = false) {
    state.currentAnalysisData = data;
    state.currentAnalysisId = data.analysis_id ?? data.id ?? data.analysis?.id ?? null;

    if (resetControls) {
      resetTableFilters();
    }

    els.emptyWorkspace.hidden = true;
    els.analysisWorkspace.hidden = false;
    updateTopBarControls();

    renderAnalysisHeader();
    renderMetricsStrip();
    renderSubmissionHealth();
    renderComparisonsTable();
  }

  function renderAnalysisHeader() {
    const analysis = state.currentAnalysisData?.analysis || {};
    const title = analysis.title || `Analysis #${state.currentAnalysisId}`;
    els.analysisHeaderTitle.textContent = title;

    els.analysisHeaderMeta.innerHTML = '';

    if (analysis.created_at) {
      const dateSpan = document.createElement('span');
      dateSpan.textContent = formatTimestamp(analysis.created_at);
      els.analysisHeaderMeta.appendChild(dateSpan);
    }

    const minWords = Number(analysis.min_words) || 20;
    const minSpan = document.createElement('span');
    minSpan.className = 'badge badge-low tabular-nums';
    minSpan.textContent = `Min ${minWords} words`;
    els.analysisHeaderMeta.appendChild(minSpan);

    if (analysis.has_boilerplate || (analysis.boilerplate_text && analysis.boilerplate_text.trim())) {
      const bpSpan = document.createElement('span');
      bpSpan.className = 'badge badge-low';
      bpSpan.textContent = 'Boilerplate excluded';
      els.analysisHeaderMeta.appendChild(bpSpan);
    }
  }

  function renderMetricsStrip() {
    const analysis = state.currentAnalysisData?.analysis || {};
    const submissions = Array.isArray(state.currentAnalysisData?.submissions)
      ? state.currentAnalysisData.submissions
      : [];
    const comparisons = Array.isArray(state.currentAnalysisData?.comparisons)
      ? state.currentAnalysisData.comparisons
      : [];

    const totalFiles = analysis.total_files ?? submissions.length;
    const totalPairs = analysis.total_pairs ?? comparisons.length;
    const flaggedPairs = analysis.flagged_pairs ??
      comparisons.filter((c) => Number(c.similarity_score) >= 50).length;
    const highestRaw = analysis.highest_similarity;

    els.metricFiles.textContent = String(totalFiles);
    els.metricPairs.textContent = String(totalPairs);
    els.metricFlagged.textContent = String(flaggedPairs);

    els.metricHighest.classList.remove('is-high', 'is-moderate');
    if (totalPairs === 0 || highestRaw === null || highestRaw === undefined) {
      els.metricHighest.textContent = '—';
    } else {
      const highestNum = Number(highestRaw);
      els.metricHighest.textContent = formatPercent(highestNum);
      if (highestNum >= 75) {
        els.metricHighest.classList.add('is-high');
      } else if (highestNum >= 40) {
        els.metricHighest.classList.add('is-moderate');
      }
    }
  }

  function classifySubmission(sub, minWords) {
    const rawStatus = String(sub.status || '').trim().toLowerCase();
    if (rawStatus === 'valid' || rawStatus === 'short' || rawStatus === 'empty') {
      return rawStatus;
    }
    const words = Number(sub.word_count) || 0;
    if (words === 0) return 'empty';
    if (words < minWords) return 'short';
    return 'valid';
  }

  function renderSubmissionHealth() {
    const analysis = state.currentAnalysisData?.analysis || {};
    const submissions = Array.isArray(state.currentAnalysisData?.submissions)
      ? state.currentAnalysisData.submissions
      : [];
    const comparisons = Array.isArray(state.currentAnalysisData?.comparisons)
      ? state.currentAnalysisData.comparisons
      : [];
    const minWords = Number(analysis.min_words) || 20;

    const hashCounts = {};
    submissions.forEach((sub) => {
      const st = classifySubmission(sub, minWords);
      if (st !== 'empty' && Number(sub.word_count) > 0 && sub.sha256_hash) {
        hashCounts[sub.sha256_hash] = (hashCounts[sub.sha256_hash] || 0) + 1;
      }
    });

    const exactDupIds = new Set();
    const exactDupNames = new Set();
    comparisons.forEach((comp) => {
      if (comp.is_exact_duplicate) {
        if (comp.file_a_id !== undefined && comp.file_a_id !== null) exactDupIds.add(comp.file_a_id);
        if (comp.file_b_id !== undefined && comp.file_b_id !== null) exactDupIds.add(comp.file_b_id);
        if (comp.file_a_name) exactDupNames.add(comp.file_a_name);
        if (comp.file_b_name) exactDupNames.add(comp.file_b_name);
      }
    });

    let validCount = 0;
    let dupCount = 0;
    let shortCount = 0;
    let emptyCount = 0;

    els.submissionsList.innerHTML = '';

    submissions.forEach((sub) => {
      const status = classifySubmission(sub, minWords);
      const isDuplicate =
        Boolean(sub.is_duplicate_hash || sub.is_exact_duplicate || sub.is_duplicate || sub.duplicate_of) ||
        (status !== 'empty' && Number(sub.word_count) > 0 && Boolean(sub.sha256_hash) && hashCounts[sub.sha256_hash] > 1) ||
        (sub.id !== undefined && exactDupIds.has(sub.id)) ||
        (sub.filename && exactDupNames.has(sub.filename));

      if (status === 'valid') validCount += 1;
      else if (status === 'short') shortCount += 1;
      else if (status === 'empty') emptyCount += 1;

      if (isDuplicate) dupCount += 1;

      const tr = document.createElement('tr');

      const nameTd = document.createElement('td');
      nameTd.textContent = sub.filename || 'untitled.txt';

      const wordsTd = document.createElement('td');
      wordsTd.className = 'col-num';
      wordsTd.textContent = String(sub.word_count ?? 0);

      const hashTd = document.createElement('td');
      hashTd.className = 'mono-hash';
      hashTd.textContent = shortHash(sub.sha256_hash);
      if (sub.sha256_hash) {
        hashTd.title = sub.sha256_hash;
      }

      const statusTd = document.createElement('td');
      const cluster = document.createElement('div');
      cluster.className = 'status-cluster';

      const statusBadge = document.createElement('span');
      if (status === 'valid') {
        statusBadge.className = 'badge badge-cleared';
        statusBadge.textContent = 'Valid';
      } else if (status === 'short') {
        statusBadge.className = 'badge badge-moderate';
        statusBadge.textContent = 'Short';
      } else {
        statusBadge.className = 'badge badge-low';
        statusBadge.textContent = 'Empty';
      }
      cluster.appendChild(statusBadge);

      if (isDuplicate) {
        const dupBadge = document.createElement('span');
        dupBadge.className = 'badge badge-high';
        dupBadge.textContent = 'Exact Duplicate';
        cluster.appendChild(dupBadge);
      }

      statusTd.appendChild(cluster);

      tr.appendChild(nameTd);
      tr.appendChild(wordsTd);
      tr.appendChild(hashTd);
      tr.appendChild(statusTd);
      els.submissionsList.appendChild(tr);
    });

    els.healthValid.textContent = String(validCount);
    els.healthDuplicates.textContent = String(dupCount);
    els.healthShort.textContent = String(shortCount);
    els.healthEmpty.textContent = String(emptyCount);
    els.submissionsTotalCount.textContent = String(submissions.length);

    els.healthValid.closest('.health-chip').classList.toggle('has-items', validCount > 0);
    els.healthDuplicates.closest('.health-chip').classList.toggle('has-items', dupCount > 0);
    els.healthShort.closest('.health-chip').classList.toggle('has-items', shortCount > 0);
    els.healthEmpty.closest('.health-chip').classList.toggle('has-items', emptyCount > 0);

    const serverNotice = state.currentAnalysisData?.notice;
    if (serverNotice) {
      els.analysisNotice.textContent = serverNotice;
      els.analysisNotice.hidden = false;
    } else if (validCount < 2) {
      els.analysisNotice.textContent =
        `Only ${validCount} valid submission${validCount === 1 ? '' : 's'} met the minimum threshold (${minWords} words). At least 2 valid submissions are required for pairwise comparison.`;
      els.analysisNotice.hidden = false;
    } else {
      els.analysisNotice.textContent = '';
      els.analysisNotice.hidden = true;
    }
  }

  // Similarity Report Table Filtering, Sorting & Rendering
  function updateFilterPillsUI() {
    const pills = els.filterPills.querySelectorAll('.filter-pill');
    pills.forEach((pill) => {
      pill.classList.toggle('is-active', pill.dataset.filter === state.filterMode);
    });
  }

  function updateSortHeadersUI() {
    els.sortButtons.forEach((btn) => {
      const th = btn.closest('th');
      const isActive = btn.dataset.sort === state.sortField;
      btn.classList.toggle('is-active', isActive);
      if (th) {
        if (!isActive) {
          th.setAttribute('aria-sort', 'none');
        } else {
          th.setAttribute('aria-sort', state.sortDirection === 'asc' ? 'ascending' : 'descending');
        }
      }
    });
  }

  function getFilteredAndSortedComparisons() {
    const raw = Array.isArray(state.currentAnalysisData?.comparisons)
      ? state.currentAnalysisData.comparisons
      : [];

    const q = state.filterQuery.trim().toLowerCase();

    const filtered = raw.filter((comp) => {
      const { aName, bName } = getComparisonFileNames(comp);
      if (q && !aName.toLowerCase().includes(q) && !bName.toLowerCase().includes(q)) {
        return false;
      }

      const score = Number(comp.similarity_score) || 0;
      const isExact = Boolean(comp.is_exact_duplicate);

      if (state.filterMode === 'high') {
        return score >= 75 || isExact;
      }
      if (state.filterMode === 'moderate') {
        return score >= 40 && score < 75 && !isExact;
      }
      if (state.filterMode === 'flagged') {
        return normalizeReviewStatus(comp.review_status) === 'Flagged';
      }
      return true;
    });

    const dir = state.sortDirection === 'asc' ? 1 : -1;
    const statusWeight = { Flagged: 0, Unreviewed: 1, Cleared: 2 };

    filtered.sort((a, b) => {
      if (state.sortField === 'pair') {
        const aPair = `${getComparisonFileNames(a).aName} ${getComparisonFileNames(a).bName}`;
        const bPair = `${getComparisonFileNames(b).aName} ${getComparisonFileNames(b).bName}`;
        return aPair.localeCompare(bPair) * dir;
      }
      if (state.sortField === 'matches') {
        const ca = getComparisonCounts(a);
        const cb = getComparisonCounts(b);
        if (ca.blockCount !== cb.blockCount) return (ca.blockCount - cb.blockCount) * dir;
        if (ca.wordCount !== cb.wordCount) return (ca.wordCount - cb.wordCount) * dir;
        return ((Number(a.similarity_score) || 0) - (Number(b.similarity_score) || 0)) * dir;
      }
      if (state.sortField === 'status') {
        const sa = statusWeight[normalizeReviewStatus(a.review_status)] ?? 1;
        const sb = statusWeight[normalizeReviewStatus(b.review_status)] ?? 1;
        if (sa !== sb) return (sa - sb) * dir;
        return ((Number(b.similarity_score) || 0) - (Number(a.similarity_score) || 0));
      }

      // Default: similarity
      const diff = (Number(a.similarity_score) || 0) - (Number(b.similarity_score) || 0);
      if (diff !== 0) return diff * dir;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });

    return { total: raw.length, rows: filtered };
  }

  function renderComparisonsTable() {
    updateSortHeadersUI();

    const { total, rows } = getFilteredAndSortedComparisons();
    els.resultsCountLabel.textContent = total === 0
      ? '0 pairs'
      : `Showing ${rows.length} of ${total} pair${total === 1 ? '' : 's'}`;

    els.comparisonsTbody.innerHTML = '';

    if (rows.length === 0) {
      els.tableEmptyState.hidden = false;
      if (total === 0) {
        els.tableEmptyMessage.textContent =
          'No pairwise comparisons generated (fewer than 2 valid submissions met the minimum word threshold).';
      } else {
        els.tableEmptyMessage.textContent = 'No comparison pairs match the active search or filter.';
      }
      return;
    }

    els.tableEmptyState.hidden = true;

    rows.forEach((comp, index) => {
      const tr = document.createElement('tr');

      // Rank
      const rankTd = document.createElement('td');
      rankTd.className = 'col-rank';
      rankTd.textContent = String(index + 1);

      // File Pair
      const pairTd = document.createElement('td');
      const pairWrap = document.createElement('div');
      pairWrap.className = 'pair-cell';

      const pairNames = document.createElement('div');
      pairNames.className = 'pair-names';

      const { aName, bName } = getComparisonFileNames(comp);
      const spanA = document.createElement('span');
      spanA.textContent = aName;
      const spanSep = document.createElement('span');
      spanSep.className = 'pair-sep';
      spanSep.textContent = '×';
      const spanB = document.createElement('span');
      spanB.textContent = bName;

      pairNames.appendChild(spanA);
      pairNames.appendChild(spanSep);
      pairNames.appendChild(spanB);
      pairWrap.appendChild(pairNames);

      if (comp.teacher_note && String(comp.teacher_note).trim().length > 0) {
        const notePreview = document.createElement('span');
        notePreview.className = 'pair-submeta';
        const trimmed = String(comp.teacher_note).trim();
        notePreview.textContent = trimmed.length > 68 ? `Note: ${trimmed.slice(0, 65)}...` : `Note: ${trimmed}`;
        pairWrap.appendChild(notePreview);
      }

      pairTd.appendChild(pairWrap);

      // Similarity % + hairline bar + Exact Duplicate tag
      const simTd = document.createElement('td');
      const simCell = document.createElement('div');
      simCell.className = 'sim-cell';

      const score = Number(comp.similarity_score) || 0;
      const isExact = Boolean(comp.is_exact_duplicate);
      const tier = getSeverityTier(score, isExact);

      const track = document.createElement('div');
      track.className = 'sim-bar-track';
      track.setAttribute('aria-hidden', 'true');

      const fill = document.createElement('div');
      fill.className = `sim-bar-fill is-${tier}`;
      fill.style.width = `${Math.max(0, Math.min(100, score))}%`;
      track.appendChild(fill);

      const pct = document.createElement('span');
      pct.className = `sim-percent is-${tier}`;
      pct.textContent = formatPercent(score);

      simCell.appendChild(track);
      simCell.appendChild(pct);

      if (isExact) {
        const dupTag = document.createElement('span');
        dupTag.className = 'badge badge-high';
        dupTag.textContent = 'Exact duplicate';
        simCell.appendChild(dupTag);
      }

      simTd.appendChild(simCell);

      // Matched Passages
      const matchTd = document.createElement('td');
      matchTd.className = 'matches-cell';
      const { blockCount, wordCount } = getComparisonCounts(comp);
      const strongCount = document.createElement('strong');
      strongCount.textContent = String(blockCount);
      matchTd.appendChild(strongCount);
      matchTd.appendChild(
        document.createTextNode(` passage${blockCount === 1 ? '' : 's'} (${wordCount}w)`)
      );

      // Review Status
      const statusTd = document.createElement('td');
      const normStatus = normalizeReviewStatus(comp.review_status);
      const statusPill = document.createElement('span');
      statusPill.className = `badge ${getStatusBadgeClass(normStatus)}`;
      statusPill.textContent = normStatus;
      statusTd.appendChild(statusPill);

      // Action
      const actionTd = document.createElement('td');
      actionTd.className = 'col-action';
      const compareBtn = document.createElement('button');
      compareBtn.type = 'button';
      compareBtn.className = 'btn btn-secondary btn-table';
      compareBtn.textContent = 'Inspect passages';
      compareBtn.dataset.comparisonId = String(comp.id);
      compareBtn.addEventListener('click', () => openDiffModal(comp.id));
      actionTd.appendChild(compareBtn);

      tr.appendChild(rankTd);
      tr.appendChild(pairTd);
      tr.appendChild(simTd);
      tr.appendChild(matchTd);
      tr.appendChild(statusTd);
      tr.appendChild(actionTd);

      els.comparisonsTbody.appendChild(tr);
    });
  }

  // XSS-Safe Side-by-Side Diff Rendering & Navigation
  function renderHighlightedText(rawText, blocks, side) {
    if (rawText === null || rawText === undefined || rawText === '') {
      return '';
    }

    const text = String(rawText);
    const len = text.length;
    const startKey = side === 'a' ? 'a_start' : 'b_start';
    const endKey = side === 'a' ? 'a_end' : 'b_end';

    const ranges = [];
    (blocks || []).forEach((block, i) => {
      const start = Math.max(0, Math.min(len, Number.parseInt(block[startKey], 10)));
      const end = Math.max(0, Math.min(len, Number.parseInt(block[endKey], 10)));
      const matchIndex = Number.isInteger(block.index) ? block.index : i;
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        ranges.push({ start, end, matchIndex });
      }
    });

    // Sort independently by start ascending, then longest end first
    ranges.sort((r1, r2) => {
      if (r1.start !== r2.start) return r1.start - r2.start;
      return r2.end - r1.end;
    });

    const parts = [];
    let cursor = 0;

    for (const range of ranges) {
      if (range.end <= cursor) {
        continue;
      }
      const effectiveStart = Math.max(cursor, range.start);
      if (effectiveStart > cursor) {
        parts.push(escapeHtml(text.slice(cursor, effectiveStart)));
      }
      const safeIndex = Number.parseInt(range.matchIndex, 10);
      parts.push(
        `<mark class="diff-mark" data-match-index="${Number.isFinite(safeIndex) ? safeIndex : 0}">${escapeHtml(
          text.slice(effectiveStart, range.end)
        )}</mark>`
      );
      cursor = range.end;
    }

    if (cursor < len) {
      parts.push(escapeHtml(text.slice(cursor)));
    }

    return parts.join('');
  }

  function scrollPaneToMark(paneEl, markEl) {
    if (!paneEl || !markEl) return;
    const paneRect = paneEl.getBoundingClientRect();
    const markRect = markEl.getBoundingClientRect();
    const offsetInsidePane = markRect.top - paneRect.top;
    const targetTop = paneEl.scrollTop + offsetInsidePane - paneEl.clientHeight / 3;
    paneEl.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }

  function activateMatch(matchIndex, scrollToMarks = true) {
    state.activeMatchIndex = matchIndex;
    const targetStr = String(matchIndex);

    els.diffMatchStrip.querySelectorAll('.match-pill').forEach((pill) => {
      pill.classList.toggle('is-active', pill.dataset.matchIndex === targetStr);
    });

    const updatePaneMarks = (paneEl) => {
      let firstMatchEl = null;
      paneEl.querySelectorAll('mark.diff-mark').forEach((mark) => {
        const isTarget = mark.dataset.matchIndex === targetStr;
        mark.classList.toggle('is-active', isTarget);
        if (isTarget && !firstMatchEl) {
          firstMatchEl = mark;
        }
      });
      if (scrollToMarks && firstMatchEl) {
        scrollPaneToMark(paneEl, firstMatchEl);
      }
    };

    updatePaneMarks(els.diffFileABody);
    updatePaneMarks(els.diffFileBBody);
  }

  function setSelectedReviewStatus(status) {
    const normalized = normalizeReviewStatus(status);
    state.selectedReviewStatus = normalized;
    els.reviewStatusGroup.querySelectorAll('.segment-btn').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.status === normalized));
    });
  }

  function showDiffModalStatus(message, isError = false) {
    els.diffModalStatus.textContent = message;
    els.diffModalStatus.classList.toggle('is-error', isError);
    els.diffModalStatus.hidden = false;
  }

  function clearDiffModalStatus() {
    els.diffModalStatus.textContent = '';
    els.diffModalStatus.classList.remove('is-error');
    els.diffModalStatus.hidden = true;
  }

  async function openDiffModal(comparisonId) {
    state.lastFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.currentComparison = null;
    state.activeMatchIndex = null;

    els.diffModal.hidden = false;
    document.body.classList.add('modal-open');

    els.diffModalTitle.textContent = 'Loading Comparison...';
    els.diffModalScore.textContent = '—';
    els.diffModalScore.className = 'badge badge-low tabular-nums';
    els.diffModalDupBadge.hidden = true;
    els.diffModalBoilerplateBadge.hidden = true;
    els.diffModalSubtitle.innerHTML = '';
    els.diffMatchStrip.innerHTML = '';
    els.diffFileAName.textContent = 'File A';
    els.diffFileAMeta.textContent = '';
    els.diffFileABody.innerHTML = '';
    els.diffFileBName.textContent = 'File B';
    els.diffFileBMeta.textContent = '';
    els.diffFileBBody.innerHTML = '';
    els.teacherNoteInput.value = '';
    els.reviewSaveStatus.textContent = '';
    els.saveReviewBtn.disabled = true;
    showDiffModalStatus('Loading submission comparison...');
    els.diffCloseBtn.focus();

    try {
      const comp = window.SimiCheckEngine.getComparison(comparisonId);
      if (!comp) {
        showDiffModalStatus('Comparison record was not found.', true);
        return;
      }

      state.currentComparison = comp;
      clearDiffModalStatus();

      const fileA = comp.file_a || {};
      const fileB = comp.file_b || {};
      const aName = fileA.filename || 'File A';
      const bName = fileB.filename || 'File B';

      els.diffModalTitle.textContent = `${aName} vs ${bName}`;
      els.diffModalScore.textContent = formatPercent(comp.similarity_score);
      els.diffModalScore.className = `badge tabular-nums ${getScoreBadgeClass(
        comp.similarity_score,
        comp.is_exact_duplicate
      )}`;
      els.diffModalDupBadge.hidden = !comp.is_exact_duplicate;
      els.diffModalBoilerplateBadge.hidden = !(comp.boilerplate_text && comp.boilerplate_text.trim().length > 0);

      // Header SHA-256 & Session Subtitle
      els.diffModalSubtitle.innerHTML = '';
      if (comp.analysis_title) {
        const titleSpan = document.createElement('span');
        titleSpan.textContent = comp.analysis_title;
        els.diffModalSubtitle.appendChild(titleSpan);
      }

      const hashASpan = document.createElement('span');
      hashASpan.className = 'mono-hash';
      hashASpan.textContent = `A: ${shortHash(fileA.sha256_hash)}`;
      if (fileA.sha256_hash) hashASpan.title = `${aName} SHA-256: ${fileA.sha256_hash}`;

      const hashBSpan = document.createElement('span');
      hashBSpan.className = 'mono-hash';
      hashBSpan.textContent = `B: ${shortHash(fileB.sha256_hash)}`;
      if (fileB.sha256_hash) hashBSpan.title = `${bName} SHA-256: ${fileB.sha256_hash}`;

      els.diffModalSubtitle.appendChild(hashASpan);
      els.diffModalSubtitle.appendChild(hashBSpan);

      // Pane Headers
      els.diffFileAName.textContent = aName;
      els.diffFileAMeta.textContent = `${fileA.word_count ?? 0} words (${shortHash(fileA.sha256_hash)})`;
      els.diffFileBName.textContent = bName;
      els.diffFileBMeta.textContent = `${fileB.word_count ?? 0} words (${shortHash(fileB.sha256_hash)})`;

      // Match Navigation Strip
      const blocks = Array.isArray(comp.matching_blocks) ? comp.matching_blocks : [];
      els.diffMatchStrip.innerHTML = '';

      if (blocks.length === 0) {
        const emptyMsg = document.createElement('span');
        emptyMsg.className = 'match-strip-empty';
        emptyMsg.textContent =
          'No multi-word passages (≥ 4 words) matched; similarity score reflects scattered lexical overlap.';
        els.diffMatchStrip.appendChild(emptyMsg);
      } else {
        const stripLabel = document.createElement('span');
        stripLabel.className = 'match-strip-label';
        stripLabel.textContent = 'Shared passages:';
        els.diffMatchStrip.appendChild(stripLabel);

        blocks.forEach((block, i) => {
          const idx = Number.isInteger(block.index) ? block.index : i;
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'match-pill';
          pill.dataset.matchIndex = String(idx);
          const wc = Number(block.word_count) || 0;
          pill.textContent = `Passage #${i + 1} (${wc}w)`;
          pill.addEventListener('click', () => activateMatch(idx, true));
          els.diffMatchStrip.appendChild(pill);
        });
      }

      // Highlighted Side-by-Side Text (strictly XSS-escaped)
      els.diffFileABody.innerHTML = renderHighlightedText(fileA.raw_text, blocks, 'a');
      els.diffFileBBody.innerHTML = renderHighlightedText(fileB.raw_text, blocks, 'b');
      els.diffFileABody.scrollTop = 0;
      els.diffFileBBody.scrollTop = 0;

      // Teacher Review Decision
      setSelectedReviewStatus(comp.review_status);
      els.teacherNoteInput.value = comp.teacher_note || '';
      els.reviewSaveStatus.textContent = '';
      els.reviewSaveStatus.classList.remove('is-error');
      els.saveReviewBtn.disabled = false;
    } catch {
      showDiffModalStatus('Network error while loading comparison details.', true);
    }
  }

  function closeDiffModal() {
    if (els.diffModal.hidden) return;
    els.diffModal.hidden = true;
    document.body.classList.remove('modal-open');
    state.currentComparison = null;
    if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === 'function') {
      state.lastFocusedElement.focus();
    }
  }

  async function handleSaveReview() {
    if (!state.currentComparison || state.isSavingReview) return;

    state.isSavingReview = true;
    els.saveReviewBtn.disabled = true;
    els.saveReviewBtn.textContent = 'Saving...';
    els.reviewSaveStatus.textContent = '';
    els.reviewSaveStatus.classList.remove('is-error');

    const payload = {
      review_status: state.selectedReviewStatus.toLowerCase(),
      teacher_note: els.teacherNoteInput.value,
    };

    try {
      const updated = window.SimiCheckEngine.updateComparisonReview(
        state.currentComparison.id,
        payload
      );
      if (!updated) {
        els.reviewSaveStatus.textContent = 'Comparison not found.';
        els.reviewSaveStatus.classList.add('is-error');
        return;
      }

      const savedStatus = normalizeReviewStatus(updated.review_status ?? payload.review_status);
      const savedNote = updated.teacher_note ?? payload.teacher_note;

      state.currentComparison.review_status = savedStatus;
      state.currentComparison.teacher_note = savedNote;
      setSelectedReviewStatus(savedStatus);

      // Update in-memory currentAnalysisData row and re-render table preserving filters & scroll
      const comparisons = state.currentAnalysisData?.comparisons;
      if (Array.isArray(comparisons)) {
        const row = comparisons.find((c) => Number(c.id) === Number(state.currentComparison.id));
        if (row) {
          row.review_status = savedStatus;
          row.teacher_note = savedNote;
        }
      }

      const scrollX = window.scrollX;
      const scrollY = window.scrollY;
      renderComparisonsTable();
      window.scrollTo(scrollX, scrollY);

      els.reviewSaveStatus.textContent = 'Saved';
    } catch {
      els.reviewSaveStatus.textContent = 'Network error while saving.';
      els.reviewSaveStatus.classList.add('is-error');
    } finally {
      state.isSavingReview = false;
      els.saveReviewBtn.disabled = false;
      els.saveReviewBtn.textContent = 'Save decision';
    }
  }

  // Event Wiring
  function bindEvents() {
    els.toggleUploadBtn.addEventListener('click', () => {
      setUploadPanelOpen(els.uploadPanel.hidden);
    });

    els.historySelect.addEventListener('change', () => {
      const val = els.historySelect.value;
      if (val) {
        loadAnalysis(Number(val));
      }
    });

    els.deleteAnalysisBtn.addEventListener('click', handleDeleteCurrentAnalysis);
    els.exportCsvBtn.addEventListener('click', handleExportCsv);

    // Dropzone & File Input
    els.fileInput.addEventListener('change', () => {
      addFilesToQueue(els.fileInput.files);
      els.fileInput.value = '';
    });

    els.dropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });

    els.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });

    els.dropzone.addEventListener('dragleave', (e) => {
      if (!els.dropzone.contains(e.relatedTarget)) {
        els.dropzone.classList.remove('is-dragover');
      }
    });

    els.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropzone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files) {
        addFilesToQueue(e.dataTransfer.files);
      }
    });

    els.clearFilesBtn.addEventListener('click', () => {
      state.queuedFiles = [];
      renderQueuedFiles();
      clearUploadError();
    });

    els.uploadForm.addEventListener('submit', handleUploadSubmit);

    // Report Search, Filters & Sorting
    els.searchInput.addEventListener('input', () => {
      state.filterQuery = els.searchInput.value;
      renderComparisonsTable();
    });

    els.filterPills.addEventListener('click', (e) => {
      const pill = e.target.closest('.filter-pill');
      if (!pill || !pill.dataset.filter) return;
      state.filterMode = pill.dataset.filter;
      updateFilterPillsUI();
      renderComparisonsTable();
    });

    els.sortButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.sort;
        if (!field) return;
        if (state.sortField === field) {
          state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortField = field;
          state.sortDirection = field === 'pair' ? 'asc' : 'desc';
        }
        renderComparisonsTable();
      });
    });

    // Diff Modal Events
    els.diffCloseBtn.addEventListener('click', closeDiffModal);

    els.diffModal.addEventListener('click', (e) => {
      if (e.target === els.diffModal) {
        closeDiffModal();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !els.diffModal.hidden) {
        closeDiffModal();
      }
    });

    // Click inside diff pane <mark> highlights & sync-scrolls both panes
    const handleMarkClick = (e) => {
      const mark = e.target.closest('mark.diff-mark');
      if (!mark) return;
      const idx = Number.parseInt(mark.dataset.matchIndex, 10);
      if (Number.isFinite(idx)) {
        activateMatch(idx, true);
      }
    };
    els.diffFileABody.addEventListener('click', handleMarkClick);
    els.diffFileBBody.addEventListener('click', handleMarkClick);

    // Review Segmented Control
    els.reviewStatusGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.segment-btn');
      if (!btn || !btn.dataset.status) return;
      setSelectedReviewStatus(btn.dataset.status);
      els.reviewSaveStatus.textContent = '';
    });

    els.teacherNoteInput.addEventListener('input', () => {
      els.reviewSaveStatus.textContent = '';
    });

    els.saveReviewBtn.addEventListener('click', handleSaveReview);

    if (els.loadSamplesBtn) {
      els.loadSamplesBtn.addEventListener('click', handleLoadSampleEssays);
    }
  }

  function initTheme() {
    const saved = window.localStorage?.getItem('simicheck_theme');
    if (saved === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        if (isDark) {
          document.documentElement.removeAttribute('data-theme');
          window.localStorage?.setItem('simicheck_theme', 'light');
        } else {
          document.documentElement.setAttribute('data-theme', 'dark');
          window.localStorage?.setItem('simicheck_theme', 'dark');
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    bindEvents();
    fetchAnalysesList(null, true);
  });
})();
