(function (global) {
  'use strict';

  const STORAGE_KEY = 'simicheck_static_store_v1';
  const WORD_RE = /[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?/g;
  const CSV_FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r']);

  // Standard English stop-word set (aligned with scikit-learn ENGLISH_STOP_WORDS)
  const ENGLISH_STOP_WORDS = new Set([
    'a','about','above','across','after','afterwards','again','against','all','almost',
    'alone','along','already','also','although','always','am','among','amongst','amoungst',
    'amount','an','and','another','any','anyhow','anyone','anything','anyway','anywhere',
    'are','around','as','at','back','be','became','because','become','becomes','becoming',
    'been','before','beforehand','behind','being','below','beside','besides','between',
    'beyond','bill','both','bottom','but','by','call','can','cannot','cant','co','con',
    'could','couldnt','cry','de','describe','detail','do','done','down','due','during',
    'each','eg','eight','either','eleven','else','elsewhere','empty','enough','etc','even',
    'ever','every','everyone','everything','everywhere','except','few','fifteen','fifty',
    'fill','find','fire','first','five','for','former','formerly','forty','found','four',
    'from','front','full','further','get','give','go','had','has','hasnt','have','he',
    'hence','her','here','hereafter','hereby','herein','hereupon','hers','herself','him',
    'himself','his','how','however','hundred','i','ie','if','in','inc','indeed','interest',
    'into','is','it','its','itself','keep','last','latter','latterly','least','less','ltd',
    'made','many','may','me','meanwhile','might','mill','mine','more','moreover','most',
    'mostly','move','much','must','my','myself','name','namely','neither','never',
    'nevertheless','next','nine','no','nobody','none','noone','nor','not','nothing','now',
    'nowhere','of','off','often','on','once','one','only','onto','or','other','others',
    'otherwise','our','ours','ourselves','out','over','own','part','per','perhaps','please',
    'put','rather','re','same','see','seem','seemed','seeming','seems','serious','several',
    'she','should','show','side','since','sincere','six','sixty','so','some','somehow',
    'someone','something','sometime','sometimes','somewhere','still','such','system','take',
    'ten','than','that','the','their','them','themselves','then','thence','there',
    'thereafter','thereby','therefore','therein','thereupon','these','they','thick','thin',
    'third','this','those','though','three','through','throughout','thru','thus','to',
    'together','too','top','toward','towards','twelve','twenty','two','un','under','until',
    'up','upon','us','very','via','was','we','well','were','what','whatever','when',
    'whence','whenever','where','whereafter','whereas','whereby','wherein','whereupon',
    'wherever','whether','which','while','whither','who','whoever','whole','whom','whose',
    'why','will','with','within','without','would','yet','you','your','yours','yourself',
    'yourselves'
  ]);

  function normalizeText(raw) {
    let text = String(raw ?? '');
    if (text.startsWith('\ufeff')) {
      text = text.slice(1);
    }
    return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Compact pure-JS SHA-256 fallback (for non-HTTPS/file:// contexts where crypto.subtle is absent)
  function sha256Fallback(str) {
    const bytes = new TextEncoder().encode(str);
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    let H = [
      0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
      0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19
    ];
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const W = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((W[i-15] >>> 7) | (W[i-15] << 25)) ^ ((W[i-15] >>> 18) | (W[i-15] << 14)) ^ (W[i-15] >>> 3);
        const s1 = ((W[i-2] >>> 17) | (W[i-2] << 15)) ^ ((W[i-2] >>> 19) | (W[i-2] << 13)) ^ (W[i-2] >>> 10);
        W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H = [
        (H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
        (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0
      ];
    }
    return H.map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  async function computeSha256(text) {
    const normalized = text.trim() ? text.trim().split(/\s+/).join(' ') : '';
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    return sha256Fallback(normalized);
  }

  function extractWords(text) {
    const matches = text.match(WORD_RE);
    return matches ? matches : [];
  }

  function tokenizeWithSpans(text) {
    const tokens = [];
    const re = new RegExp(WORD_RE.source, 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      tokens.push({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
    }
    return tokens;
  }

  function findBoilerplateSpans(text, boilerplate) {
    if (!boilerplate || !boilerplate.trim() || !text) return [];
    const chunks = [];
    const fullTokens = extractWords(boilerplate);
    if (fullTokens.length >= 3) {
      chunks.push(fullTokens);
    }

    const lines = boilerplate.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const lineTokens = extractWords(line);
      if (lineTokens.length >= 4 || (lines.length === 1 && lineTokens.length >= 1)) {
        chunks.push(lineTokens);
      }
    }

    const spans = [];
    for (const tokens of chunks) {
      const pattern = '\\b' + tokens.map(escapeRegExp).join('\\W+') + '\\b';
      const re = new RegExp(pattern, 'gi');
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length > 0) {
          spans.push([m.index, m.index + m[0].length]);
        }
        if (re.lastIndex === m.index) re.lastIndex++;
      }
    }

    if (spans.length === 0) return [];
    spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [spans[0]];
    for (let i = 1; i < spans.length; i++) {
      const prev = merged[merged.length - 1];
      if (spans[i][0] <= prev[1]) {
        prev[1] = Math.max(prev[1], spans[i][1]);
      } else {
        merged.push(spans[i]);
      }
    }
    return merged;
  }

  function stripBoilerplate(text, boilerplate) {
    const spans = findBoilerplateSpans(text, boilerplate);
    if (spans.length === 0) return text;
    let out = '';
    let cursor = 0;
    for (const [start, end] of spans) {
      if (start > cursor) out += text.slice(cursor, start);
      out += ' ';
      cursor = Math.max(cursor, end);
    }
    if (cursor < text.length) out += text.slice(cursor);
    return out;
  }

  function overlapsAnySpan(start, end, spans) {
    for (let i = 0; i < spans.length; i++) {
      const [s, e] = spans[i];
      if (e <= start) continue;
      if (s >= end) break;
      return true;
    }
    return false;
  }

  // Exact equivalent of Python's difflib.SequenceMatcher.get_matching_blocks (autojunk=False)
  function getMatchingBlocks(a, b) {
    const b2j = new Map();
    for (let j = 0; j < b.length; j++) {
      const elt = b[j];
      let list = b2j.get(elt);
      if (!list) {
        list = [];
        b2j.set(elt, list);
      }
      list.push(j);
    }

    function findLongestMatch(alo, ahi, blo, bhi) {
      let besti = alo;
      let bestj = blo;
      let bestsize = 0;
      let j2len = new Map();

      for (let i = alo; i < ahi; i++) {
        const newj2len = new Map();
        const indices = b2j.get(a[i]);
        if (indices) {
          for (let idx = 0; idx < indices.length; idx++) {
            const j = indices[idx];
            if (j < blo) continue;
            if (j >= bhi) break;
            const k = (j2len.get(j - 1) || 0) + 1;
            newj2len.set(j, k);
            if (k > bestsize) {
              besti = i - k + 1;
              bestj = j - k + 1;
              bestsize = k;
            }
          }
        }
        j2len = newj2len;
      }
      return { a: besti, b: bestj, size: bestsize };
    }

    const queue = [[0, a.length, 0, b.length]];
    const matchingBlocks = [];
    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const match = findLongestMatch(alo, ahi, blo, bhi);
      if (match.size > 0) {
        matchingBlocks.push(match);
        if (alo < match.a && blo < match.b) {
          queue.push([alo, match.a, blo, match.b]);
        }
        if (match.a + match.size < ahi && match.b + match.size < bhi) {
          queue.push([match.a + match.size, ahi, match.b + match.size, bhi]);
        }
      }
    }

    matchingBlocks.sort((x, y) => x.a - y.a || x.b - y.b);

    // Collapse adjacent matching blocks
    const collapsed = [];
    let i1 = 0, j1 = 0, k1 = 0;
    for (const block of matchingBlocks) {
      if (i1 + k1 === block.a && j1 + k1 === block.b) {
        k1 += block.size;
      } else {
        if (k1 > 0) collapsed.push({ a: i1, b: j1, size: k1 });
        i1 = block.a;
        j1 = block.b;
        k1 = block.size;
      }
    }
    if (k1 > 0) collapsed.push({ a: i1, b: j1, size: k1 });
    return collapsed;
  }

  function extractMatchingBlocks(rawA, rawB, boilerplate, minBlockWords = 4) {
    const bpSpansA = findBoilerplateSpans(rawA, boilerplate);
    const bpSpansB = findBoilerplateSpans(rawB, boilerplate);
    const tokensA = tokenizeWithSpans(rawA);
    const tokensB = tokenizeWithSpans(rawB);

    const wordsA = tokensA.map((t, idx) =>
      overlapsAnySpan(t.start, t.end, bpSpansA) ? `__bp_a_${idx}__` : t.word
    );
    const wordsB = tokensB.map((t, idx) =>
      overlapsAnySpan(t.start, t.end, bpSpansB) ? `__bp_b_${idx}__` : t.word
    );

    const rawBlocks = getMatchingBlocks(wordsA, wordsB);
    const result = [];
    let index = 1;
    for (const block of rawBlocks) {
      if (block.size < minBlockWords) continue;
      if (wordsA[block.a].startsWith('__bp_a_')) continue;
      const aStart = tokensA[block.a].start;
      const aEnd = tokensA[block.a + block.size - 1].end;
      const bStart = tokensB[block.b].start;
      const bEnd = tokensB[block.b + block.size - 1].end;
      result.push({
        index: index++,
        a_start: aStart,
        a_end: aEnd,
        b_start: bStart,
        b_end: bEnd,
        word_count: block.size,
        excerpt: rawA.slice(aStart, aEnd).slice(0, 140),
      });
    }
    return result;
  }

  // Exact scikit-learn TfidfVectorizer(smooth_idf=True, norm='l2') + cosine_similarity
  function computeTfidfCosineMatrix(cleanedDocs) {
    const n = cleanedDocs.length;
    const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
    if (n < 2) return matrix;

    function buildVectors(useStopWords) {
      const docTermCounts = [];
      const df = new Map();

      for (let d = 0; d < n; d++) {
        const tokens = cleanedDocs[d].match(/\b[a-z0-9]{2,}\b/g) || [];
        const counts = new Map();
        for (const tok of tokens) {
          if (useStopWords && ENGLISH_STOP_WORDS.has(tok)) continue;
          counts.set(tok, (counts.get(tok) || 0) + 1);
        }
        docTermCounts.push(counts);
        for (const term of counts.keys()) {
          df.set(term, (df.get(term) || 0) + 1);
        }
      }

      if (df.size === 0) return null;

      const vectors = [];
      for (let d = 0; d < n; d++) {
        const vec = new Map();
        let normSq = 0;
        for (const [term, tf] of docTermCounts[d].entries()) {
          const idf = Math.log((1 + n) / (1 + df.get(term))) + 1;
          const val = tf * idf;
          vec.set(term, val);
          normSq += val * val;
        }
        const norm = Math.sqrt(normSq);
        if (norm > 0) {
          for (const [term, val] of vec.entries()) {
            vec.set(term, val / norm);
          }
        }
        vectors.push(vec);
      }
      return vectors;
    }

    let vectors = buildVectors(true);
    if (!vectors) {
      vectors = buildVectors(false);
    }
    if (!vectors) {
      return matrix;
    }

    for (let i = 0; i < n; i++) {
      matrix[i][i] = 1;
      for (let j = i + 1; j < n; j++) {
        const va = vectors[i];
        const vb = vectors[j];
        const [smaller, larger] = va.size <= vb.size ? [va, vb] : [vb, va];
        let dot = 0;
        for (const [term, val] of smaller.entries()) {
          const other = larger.get(term);
          if (other !== undefined) dot += val * other;
        }
        const clamped = Math.max(0, Math.min(1, dot));
        matrix[i][j] = clamped;
        matrix[j][i] = clamped;
      }
    }
    return matrix;
  }

  async function analyzeSubmissions(filesInput, boilerplate = '', minWords = 20) {
    const submissions = [];
    for (let i = 0; i < filesInput.length; i++) {
      const { filename, text } = filesInput[i];
      const rawText = normalizeText(text);
      const wordCount = extractWords(rawText).length;
      const charCount = rawText.length;
      const sha256Hash = await computeSha256(rawText);
      const status = wordCount === 0 ? 'empty' : wordCount < minWords ? 'short' : 'valid';
      submissions.push({
        filename,
        word_count: wordCount,
        char_count: charCount,
        sha256_hash: sha256Hash,
        status,
        raw_text: rawText,
      });
    }

    const validIndices = [];
    submissions.forEach((s, idx) => {
      if (s.status === 'valid') validIndices.push(idx);
    });

    const comparisons = [];
    let notice = null;

    if (validIndices.length < 2) {
      notice = `Only ${validIndices.length} valid file(s) met the minimum word threshold (${minWords} words). At least 2 valid files are needed for pairwise comparison.`;
    } else {
      const cleanedDocs = validIndices.map((idx) => {
        const stripped = stripBoilerplate(submissions[idx].raw_text, boilerplate);
        return extractWords(stripped).map((w) => w.toLowerCase()).join(' ');
      });

      const simMatrix = computeTfidfCosineMatrix(cleanedDocs);
      const totalPairs = (validIndices.length * (validIndices.length - 1)) / 2;

      for (let i = 0; i < validIndices.length; i++) {
        for (let j = i + 1; j < validIndices.length; j++) {
          const idxA = validIndices[i];
          const idxB = validIndices[j];
          const subA = submissions[idxA];
          const subB = submissions[idxB];
          const isExact = subA.sha256_hash === subB.sha256_hash;
          const score = isExact
            ? 100.0
            : Math.round(Math.max(0, Math.min(1, simMatrix[i][j])) * 1000) / 10;

          const shouldExtract = totalPairs <= 300 || score >= 5.0 || isExact;
          const blocks = shouldExtract
            ? extractMatchingBlocks(subA.raw_text, subB.raw_text, boilerplate, 4)
            : [];
          const matchedWords = blocks.reduce((acc, b) => acc + b.word_count, 0);

          comparisons.push({
            file_a_idx: idxA,
            file_b_idx: idxB,
            similarity_score: score,
            is_exact_duplicate: isExact,
            matching_blocks: blocks,
            match_count: blocks.length,
            matched_words: matchedWords,
          });
        }
      }

      comparisons.sort((x, y) => {
        if (y.similarity_score !== x.similarity_score) return y.similarity_score - x.similarity_score;
        if (Number(y.is_exact_duplicate) !== Number(x.is_exact_duplicate)) {
          return Number(y.is_exact_duplicate) - Number(x.is_exact_duplicate);
        }
        return y.matched_words - x.matched_words;
      });
    }

    const flaggedPairs = comparisons.filter(
      (c) => c.similarity_score >= 50.0 || c.is_exact_duplicate
    ).length;
    const highestSimilarity = comparisons.length > 0 ? comparisons[0].similarity_score : 0.0;

    return {
      submissions,
      comparisons,
      summary: {
        total_files: submissions.length,
        valid_files: validIndices.length,
        total_pairs: comparisons.length,
        flagged_pairs: flaggedPairs,
        highest_similarity: highestSimilarity,
      },
      notice,
    };
  }

  // LocalStorage Persistence Layer (mirrors database.py API shapes)
  function createEmptyStore() {
    return {
      nextAnalysisId: 1,
      nextSubmissionId: 1,
      nextComparisonId: 1,
      analyses: [],
      submissions: [],
      comparisons: [],
    };
  }

  let memoryStore = createEmptyStore();

  function loadStore() {
    if (typeof global.localStorage === 'undefined') return memoryStore;
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyStore();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.analyses)) return createEmptyStore();
      return parsed;
    } catch {
      return createEmptyStore();
    }
  }

  function saveStore(store) {
    memoryStore = store;
    if (typeof global.localStorage === 'undefined') return;
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Keep working in memory if storage quota is exceeded
    }
  }

  function deduplicateFilename(name, used) {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let counter = 2;
    while (true) {
      const candidate = `${stem} (${counter})${ext}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
      counter++;
    }
  }

  function buildAnalysisResponse(store, analysisId) {
    const analysisRow = store.analyses.find((a) => a.id === Number(analysisId));
    if (!analysisRow) return null;

    const subRows = store.submissions
      .filter((s) => s.analysis_id === analysisRow.id)
      .sort((a, b) => a.id - b.id);

    const hashCounts = new Map();
    for (const row of subRows) {
      if (row.status !== 'empty') {
        hashCounts.set(row.sha256_hash, (hashCounts.get(row.sha256_hash) || 0) + 1);
      }
    }

    const dupGroups = new Map();
    let nextGroup = 1;
    const subMap = new Map();
    const submissions = subRows.map((row) => {
      subMap.set(row.id, row);
      const isDup = row.status !== 'empty' && (hashCounts.get(row.sha256_hash) || 0) >= 2;
      let dupGroup = null;
      if (isDup) {
        if (!dupGroups.has(row.sha256_hash)) {
          dupGroups.set(row.sha256_hash, nextGroup++);
        }
        dupGroup = dupGroups.get(row.sha256_hash);
      }
      return {
        id: row.id,
        analysis_id: row.analysis_id,
        filename: row.filename,
        word_count: row.word_count,
        char_count: row.char_count,
        sha256_hash: row.sha256_hash,
        status: row.status,
        is_duplicate_hash: isDup,
        duplicate_group: dupGroup,
      };
    });

    const comparisons = store.comparisons
      .filter((c) => c.analysis_id === analysisRow.id)
      .sort((a, b) => {
        if (b.similarity_score !== a.similarity_score) return b.similarity_score - a.similarity_score;
        if (Number(b.is_exact_duplicate) !== Number(a.is_exact_duplicate)) {
          return Number(b.is_exact_duplicate) - Number(a.is_exact_duplicate);
        }
        return a.id - b.id;
      })
      .map((c) => {
        const fa = subMap.get(c.file_a_id);
        const fb = subMap.get(c.file_b_id);
        const blocks = c.matching_blocks || [];
        return {
          id: c.id,
          analysis_id: c.analysis_id,
          file_a_id: c.file_a_id,
          file_b_id: c.file_b_id,
          file_a_name: fa ? fa.filename : 'File A',
          file_b_name: fb ? fb.filename : 'File B',
          file_a_word_count: fa ? fa.word_count : 0,
          file_b_word_count: fb ? fb.word_count : 0,
          file_a_hash: fa ? fa.sha256_hash : '',
          file_b_hash: fb ? fb.sha256_hash : '',
          similarity_score: c.similarity_score,
          is_exact_duplicate: Boolean(c.is_exact_duplicate),
          match_count: blocks.length,
          matched_words: blocks.reduce((acc, b) => acc + (b.word_count || 0), 0),
          review_status: c.review_status,
          teacher_note: c.teacher_note,
        };
      });

    const notice =
      analysisRow.valid_files < 2
        ? `Only ${analysisRow.valid_files} valid file(s) met the minimum word threshold (${analysisRow.min_words} words). At least 2 valid files are needed for pairwise comparison.`
        : null;

    return {
      analysis_id: analysisRow.id,
      analysis: {
        ...analysisRow,
        has_boilerplate: Boolean(analysisRow.boilerplate_text && analysisRow.boilerplate_text.trim()),
      },
      submissions,
      comparisons,
      notice,
    };
  }

  async function createAndSaveAnalysis({ files, title = '', boilerplate = '', minWords = 20 }) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('Please upload at least one .txt file.');
    }
    const parsedMin = Number.parseInt(minWords, 10);
    if (!Number.isFinite(parsedMin) || parsedMin < 1 || parsedMin > 10000) {
      throw new Error('Minimum word count must be an integer between 1 and 10000.');
    }

    const used = new Set();
    const filesInput = [];
    for (const item of files) {
      const rawName = String(item.filename || item.name || 'submission.txt').trim();
      if (!rawName.toLowerCase().endsWith('.txt')) {
        throw new Error(`Only .txt files are supported (${rawName}).`);
      }
      const safeName = deduplicateFilename(rawName, used);
      const text = typeof item.text === 'function' ? await item.text() : String(item.text ?? '');
      filesInput.push({ filename: safeName, text });
    }

    const result = await analyzeSubmissions(filesInput, boilerplate, parsedMin);
    const store = loadStore();

    const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const cleanTitle =
      title.trim() || `Batch (${filesInput.length} files) — ${nowIso.slice(0, 16).replace('T', ' ')} UTC`;

    const analysisId = store.nextAnalysisId++;
    store.analyses.push({
      id: analysisId,
      title: cleanTitle,
      created_at: nowIso,
      boilerplate_text: boilerplate,
      min_words: parsedMin,
      total_files: result.summary.total_files,
      valid_files: result.summary.valid_files,
      total_pairs: result.summary.total_pairs,
      flagged_pairs: result.summary.flagged_pairs,
      highest_similarity: result.summary.highest_similarity,
    });

    const idxToSubId = new Map();
    result.submissions.forEach((sub, idx) => {
      const subId = store.nextSubmissionId++;
      idxToSubId.set(idx, subId);
      store.submissions.push({
        id: subId,
        analysis_id: analysisId,
        filename: sub.filename,
        word_count: sub.word_count,
        char_count: sub.char_count,
        sha256_hash: sub.sha256_hash,
        status: sub.status,
        raw_text: sub.raw_text,
      });
    });

    result.comparisons.forEach((comp) => {
      const compId = store.nextComparisonId++;
      store.comparisons.push({
        id: compId,
        analysis_id: analysisId,
        file_a_id: idxToSubId.get(comp.file_a_idx),
        file_b_id: idxToSubId.get(comp.file_b_idx),
        similarity_score: comp.similarity_score,
        is_exact_duplicate: Boolean(comp.is_exact_duplicate),
        matching_blocks: comp.matching_blocks,
        review_status: 'unreviewed',
        teacher_note: '',
      });
    });

    saveStore(store);
    return buildAnalysisResponse(store, analysisId);
  }

  function listAnalyses() {
    const store = loadStore();
    return [...store.analyses]
      .sort((a, b) => (b.created_at > a.created_at ? 1 : b.created_at < a.created_at ? -1 : b.id - a.id))
      .map((a) => ({
        ...a,
        has_boilerplate: Boolean(a.boilerplate_text && a.boilerplate_text.trim()),
      }));
  }

  function getAnalysis(analysisId) {
    return buildAnalysisResponse(loadStore(), analysisId);
  }

  function getComparison(comparisonId) {
    const store = loadStore();
    const comp = store.comparisons.find((c) => c.id === Number(comparisonId));
    if (!comp) return null;
    const analysis = store.analyses.find((a) => a.id === comp.analysis_id);
    const fileA = store.submissions.find((s) => s.id === comp.file_a_id);
    const fileB = store.submissions.find((s) => s.id === comp.file_b_id);
    if (!fileA || !fileB) return null;

    return {
      id: comp.id,
      analysis_id: comp.analysis_id,
      analysis_title: analysis ? analysis.title : '',
      boilerplate_text: analysis ? analysis.boilerplate_text : '',
      similarity_score: comp.similarity_score,
      is_exact_duplicate: Boolean(comp.is_exact_duplicate),
      review_status: comp.review_status,
      teacher_note: comp.teacher_note,
      matching_blocks: comp.matching_blocks || [],
      file_a: {
        id: fileA.id,
        filename: fileA.filename,
        word_count: fileA.word_count,
        char_count: fileA.char_count,
        sha256_hash: fileA.sha256_hash,
        raw_text: fileA.raw_text,
      },
      file_b: {
        id: fileB.id,
        filename: fileB.filename,
        word_count: fileB.word_count,
        char_count: fileB.char_count,
        sha256_hash: fileB.sha256_hash,
        raw_text: fileB.raw_text,
      },
    };
  }

  function updateComparisonReview(comparisonId, { review_status, teacher_note }) {
    const store = loadStore();
    const comp = store.comparisons.find((c) => c.id === Number(comparisonId));
    if (!comp) return null;
    if (review_status !== undefined) {
      const norm = String(review_status).trim().toLowerCase();
      if (!['unreviewed', 'flagged', 'cleared'].includes(norm)) {
        throw new Error('Invalid review status.');
      }
      comp.review_status = norm;
    }
    if (teacher_note !== undefined) {
      comp.teacher_note = String(teacher_note);
    }
    saveStore(store);
    return {
      id: comp.id,
      analysis_id: comp.analysis_id,
      review_status: comp.review_status,
      teacher_note: comp.teacher_note,
    };
  }

  function deleteAnalysis(analysisId) {
    const store = loadStore();
    const idNum = Number(analysisId);
    const before = store.analyses.length;
    store.analyses = store.analyses.filter((a) => a.id !== idNum);
    store.submissions = store.submissions.filter((s) => s.analysis_id !== idNum);
    store.comparisons = store.comparisons.filter((c) => c.analysis_id !== idNum);
    saveStore(store);
    return store.analyses.length < before;
  }

  function sanitizeCsvCell(val) {
    const s = String(val ?? '');
    const safe = s.length > 0 && CSV_FORMULA_PREFIXES.has(s[0]) ? "'" + s : s;
    if (/[",\n\r]/.test(safe)) {
      return '"' + safe.replace(/"/g, '""') + '"';
    }
    return safe;
  }

  function buildCsv(analysisId) {
    const report = getAnalysis(analysisId);
    if (!report) return null;
    const header = [
      'Rank',
      'File A',
      'File B',
      'Similarity (%)',
      'Exact Duplicate',
      'Matched Passages',
      'Matched Words',
      'Review Status',
      'Teacher Note',
      'File A SHA-256 (8)',
      'File B SHA-256 (8)',
    ];
    const rows = [header.map(sanitizeCsvCell).join(',')];
    report.comparisons.forEach((c, idx) => {
      rows.push(
        [
          idx + 1,
          c.file_a_name,
          c.file_b_name,
          c.similarity_score,
          c.is_exact_duplicate ? 'Yes' : 'No',
          c.match_count,
          c.matched_words,
          c.review_status,
          c.teacher_note,
          (c.file_a_hash || '').slice(0, 8),
          (c.file_b_hash || '').slice(0, 8),
        ]
          .map(sanitizeCsvCell)
          .join(',')
      );
    });
    return rows.join('\r\n') + '\r\n';
  }

  const api = {
    analyzeSubmissions,
    createAndSaveAnalysis,
    listAnalyses,
    getAnalysis,
    getComparison,
    updateComparisonReview,
    deleteAnalysis,
    buildCsv,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.SimiCheckEngine = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
