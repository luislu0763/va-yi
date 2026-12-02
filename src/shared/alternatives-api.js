const https = require('https');
const { URL, URLSearchParams } = require('url');

const MAX_CACHE_ENTRIES = 200;
const alternativesCache = new Map();

const POS_LABELS_ZH = {
  noun: '名词',
  verb: '动词',
  adjective: '形容词',
  adverb: '副词',
  pronoun: '代词',
  preposition: '介词',
  conjunction: '连词',
  interjection: '感叹词',
  abbreviation: '缩写',
  auxiliary: '助词',
  determiner: '限定词',
  prefix: '前缀',
  suffix: '后缀',
  phrase: '短语',
  idiom: '习语'
};

function toGtxLang(code) {
  const upper = String(code || '').trim().toUpperCase();
  if (!upper || upper === 'AUTO') return 'auto';
  if (upper === 'ZH' || upper === 'ZH-HANS' || upper === 'ZH-CN') return 'zh-CN';
  if (upper === 'ZH-HANT' || upper === 'ZH-TW') return 'zh-TW';
  if (upper === 'EN-US' || upper === 'EN-GB' || upper === 'EN') return 'en';
  if (upper === 'PT-BR' || upper === 'PT-PT' || upper === 'PT') return 'pt';
  if (upper === 'NB') return 'no';
  return upper.split('-')[0].toLowerCase();
}

function localizePos(pos) {
  const key = String(pos || '').trim().toLowerCase();
  return POS_LABELS_ZH[key] || (pos ? String(pos).trim() : '');
}

async function fetchJson(urlString, timeoutMs = 4500) {
  if (typeof globalThis.fetch === 'function') {
    try {
      const res = await globalThis.fetch(urlString, {
        headers: {
          Accept: 'application/json'
        },
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(timeoutMs)
          : undefined
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (_) {
      resolve(null);
      return;
    }

    const req = https.get(
      parsed,
      {
        headers: {
          Accept: 'application/json'
        },
        timeout: timeoutMs
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve(raw ? JSON.parse(raw) : null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

async function gtxQuery(sl, tl, text, dts = ['t', 'bd', 'at']) {
  const q = String(text || '').trim();
  if (!q) return null;
  const params = new URLSearchParams({
    client: 'gtx',
    sl: sl || 'auto',
    tl: tl || 'zh-CN',
    q
  });
  for (const dt of dts) {
    params.append('dt', dt);
  }
  return fetchJson(`https://translate.googleapis.com/translate_a/single?${params.toString()}`);
}

async function datamuseQuery(word, prevWord = '', nextWord = '') {
  const cleanWord = String(word || '').trim();
  if (!/^[a-zA-Z-]{2,40}$/.test(cleanWord)) return [];
  const params = new URLSearchParams({
    ml: cleanWord.toLowerCase(),
    max: '12'
  });
  if (/^[a-zA-Z]{1,24}$/.test(String(prevWord || '').trim())) {
    params.set('lc', String(prevWord).trim().toLowerCase());
  }
  if (/^[a-zA-Z]{1,24}$/.test(String(nextWord || '').trim())) {
    params.set('rc', String(nextWord).trim().toLowerCase());
  }
  const data = await fetchJson(`https://api.datamuse.com/words?${params.toString()}`, 3500);
  return Array.isArray(data) ? data : [];
}

function extractGtxPrimaryText(data) {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return '';
  return data[0]
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
}

function extractGtxAtList(data) {
  const out = [];
  if (!Array.isArray(data) || !Array.isArray(data[5])) return out;
  for (const seg of data[5]) {
    if (!Array.isArray(seg) || !Array.isArray(seg[2])) continue;
    for (const cand of seg[2]) {
      if (Array.isArray(cand) && typeof cand[0] === 'string' && cand[0].trim()) {
        out.push(cand[0].trim());
      }
    }
  }
  return out;
}

function extractGtxDictEntries(data, baseScore = 70) {
  const out = [];
  if (!Array.isArray(data)) return out;

  const primary = extractGtxPrimaryText(data);
  if (primary) {
    out.push({ text: primary, pos: '', hint: '', score: baseScore + 12 });
  }

  for (const alt of extractGtxAtList(data)) {
    out.push({ text: alt, pos: '', hint: '', score: baseScore + 8 });
  }

  if (Array.isArray(data[1])) {
    for (const group of data[1]) {
      if (!Array.isArray(group)) continue;
      const pos = localizePos(group[0]);
      const richList = Array.isArray(group[2]) ? group[2] : null;
      if (richList && richList.length > 0) {
        for (const entry of richList) {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
          const wordText = entry[0].trim();
          const backList = Array.isArray(entry[1]) ? entry[1].slice(0, 3).join(' / ') : '';
          if (wordText) {
            out.push({ text: wordText, pos, hint: backList, score: baseScore + 5 });
          }
        }
      } else if (Array.isArray(group[1])) {
        for (const w of group[1]) {
          if (typeof w === 'string' && w.trim()) {
            out.push({ text: w.trim(), pos, hint: '', score: baseScore });
          }
        }
      }
    }
  }

  return out;
}

function extractGtxSynonyms(data) {
  const out = [];
  if (!Array.isArray(data) || !Array.isArray(data[11])) return out;
  for (const group of data[11]) {
    if (!Array.isArray(group) || !Array.isArray(group[1])) continue;
    const pos = localizePos(group[0]);
    for (const synGroup of group[1]) {
      if (!Array.isArray(synGroup) || !Array.isArray(synGroup[0])) continue;
      for (const wordText of synGroup[0].slice(0, 5)) {
        if (typeof wordText === 'string' && wordText.trim()) {
          out.push({ text: wordText.trim(), pos, hint: '近义表达', score: 52 });
        }
      }
    }
  }
  return out;
}

function commonPrefixLength(a, b) {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) i++;
  return i;
}

function findAlignedSourceToken(sourceText, candidates) {
  const src = String(sourceText || '').trim();
  if (!src || !candidates.length) return '';

  const latinTokens = src.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g) || [];
  const lowerSrc = src.toLowerCase();

  // Pass 1: exact match (word boundary for Latin, substring for CJK/other)
  for (const cand of candidates) {
    const clean = String(cand || '').trim();
    if (!clean) continue;
    if (/^[A-Za-z\s'-]+$/.test(clean)) {
      const wordsInCand = clean.split(/\s+/).filter(Boolean);
      for (const cw of wordsInCand) {
        const found = latinTokens.find((t) => t.toLowerCase() === cw.toLowerCase());
        if (found) return found;
      }
    } else if (lowerSrc.includes(clean.toLowerCase())) {
      return clean;
    }
  }

  // Pass 2: stem/prefix match for inflected Latin words (e.g. appreciation <-> appreciate)
  let bestToken = '';
  let bestPrefix = 0;
  for (const cand of candidates) {
    const wordsInCand = String(cand || '')
      .trim()
      .split(/\s+/)
      .filter((w) => /^[A-Za-z]{4,}$/.test(w));
    for (const cw of wordsInCand) {
      const cwLower = cw.toLowerCase();
      for (const tok of latinTokens) {
        if (tok.length < 4) continue;
        const prefix = commonPrefixLength(cwLower, tok.toLowerCase());
        if (prefix >= 4 && prefix >= Math.floor(Math.min(cw.length, tok.length) * 0.65)) {
          if (prefix > bestPrefix) {
            bestPrefix = prefix;
            bestToken = tok;
          }
        }
      }
    }
  }
  return bestToken;
}

function setCache(key, value) {
  if (alternativesCache.has(key)) {
    alternativesCache.delete(key);
  }
  alternativesCache.set(key, value);
  if (alternativesCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = alternativesCache.keys().next().value;
    alternativesCache.delete(oldestKey);
  }
}

function mergeAlternatives(clickedWord, items, maxCount = 12) {
  const clickedLower = String(clickedWord || '').trim().toLowerCase();
  const deduped = new Map();

  for (const item of items) {
    const text = String(item && item.text ? item.text : '').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (key === clickedLower) continue;

    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, {
        text,
        pos: item.pos || '',
        hint: item.hint || '',
        score: Number(item.score || 0)
      });
    } else {
      if (Number(item.score || 0) > existing.score) {
        existing.score = Number(item.score || 0);
      }
      if (!existing.pos && item.pos) existing.pos = item.pos;
      if (!existing.hint && item.hint) existing.hint = item.hint;
    }
  }

  return Array.from(deduped.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCount)
    .map(({ text, pos, hint }) => ({ text, pos, hint }));
}

async function getWordAlternatives({
  word,
  prevWord = '',
  nextWord = '',
  targetSentence = '',
  sourceText = '',
  sourceLang = 'AUTO',
  targetLang = 'ZH-HANS'
} = {}) {
  const cleanWord = String(word || '').trim();
  if (!cleanWord) {
    return { word: '', alignedSource: '', alternatives: [], sentenceAlternatives: [] };
  }

  const sl = toGtxLang(sourceLang);
  const tl = toGtxLang(targetLang);
  const trimmedSource = String(sourceText || '').trim();
  const trimmedTargetSentence = String(targetSentence || '').trim();

  const cacheKey = [
    sl,
    tl,
    cleanWord.toLowerCase(),
    String(prevWord || '').trim().toLowerCase(),
    String(nextWord || '').trim().toLowerCase(),
    trimmedSource.slice(0, 120)
  ].join('|');

  if (alternativesCache.has(cacheKey)) {
    const cached = alternativesCache.get(cacheKey);
    // Refresh LRU position
    alternativesCache.delete(cacheKey);
    alternativesCache.set(cacheKey, cached);
    return cached;
  }

  const reverseTargetLang = sl === 'auto' ? (tl.startsWith('en') ? 'zh-CN' : 'en') : sl;
  const shouldFetchSentence = trimmedSource.length > 0 && trimmedSource.length <= 320;
  const isEnglishTarget = tl === 'en';

  const [revData, synData, datamuseList, sentData] = await Promise.all([
    gtxQuery(tl, reverseTargetLang, cleanWord, ['t', 'bd', 'at']),
    gtxQuery(tl, reverseTargetLang, cleanWord, ['ss']),
    isEnglishTarget ? datamuseQuery(cleanWord, prevWord, nextWord) : Promise.resolve([]),
    shouldFetchSentence ? gtxQuery(sl, tl, trimmedSource, ['t', 'at']) : Promise.resolve(null)
  ]);

  const detectedSourceFromSent =
    sentData && typeof sentData[2] === 'string' && sentData[2] ? sentData[2] : '';
  const effectiveSourceLang = sl !== 'auto' ? sl : detectedSourceFromSent || reverseTargetLang;

  const reverseCandidates = [];
  const primaryRev = extractGtxPrimaryText(revData);
  if (primaryRev) reverseCandidates.push(primaryRev);
  for (const a of extractGtxAtList(revData)) reverseCandidates.push(a);
  if (Array.isArray(revData) && Array.isArray(revData[1])) {
    for (const group of revData[1]) {
      if (Array.isArray(group) && Array.isArray(group[1])) {
        for (const w of group[1].slice(0, 6)) {
          if (typeof w === 'string' && w.trim()) reverseCandidates.push(w.trim());
        }
      }
    }
  }

  const alignedSource = findAlignedSourceToken(trimmedSource, reverseCandidates);
  const pivotTerms = [];
  if (alignedSource) pivotTerms.push(alignedSource);
  if (primaryRev && primaryRev.toLowerCase() !== alignedSource.toLowerCase()) {
    pivotTerms.push(primaryRev);
  }
  if (pivotTerms.length === 0 && reverseCandidates.length > 0) {
    pivotTerms.push(reverseCandidates[0]);
  }

  const forwardLookups = await Promise.all(
    pivotTerms.slice(0, 2).map((term, idx) =>
      gtxQuery(effectiveSourceLang, tl, term, ['t', 'bd', 'at']).then((data) => ({
        term,
        isAligned: idx === 0 && Boolean(alignedSource),
        data
      }))
    )
  );

  const collected = [];
  for (const item of forwardLookups) {
    if (!item.data) continue;
    const baseScore = item.isAligned ? 90 : 72;
    collected.push(...extractGtxDictEntries(item.data, baseScore));
  }

  // Add target-language monolingual synonyms
  collected.push(...extractGtxSynonyms(synData));

  // Add Datamuse contextual synonyms for English targets
  for (let i = 0; i < datamuseList.length; i++) {
    const dm = datamuseList[i];
    if (!dm || typeof dm.word !== 'string') continue;
    const w = dm.word.trim();
    if (!w || w.includes(' ') && w.split(' ').length > 3) continue;
    const tags = Array.isArray(dm.tags) ? dm.tags : [];
    const posTag = tags.find((t) => ['n', 'v', 'adj', 'adv'].includes(t));
    const posMap = { n: '名词', v: '动词', adj: '形容词', adv: '副词' };
    collected.push({
      text: w,
      pos: posTag ? posMap[posTag] : '',
      hint: '语境近义词',
      score: Math.max(40, 66 - i * 2)
    });
  }

  // Sentence-level alternatives
  const sentenceSet = new Set();
  const sentenceAlternatives = [];
  if (sentData) {
    const sentCands = [extractGtxPrimaryText(sentData), ...extractGtxAtList(sentData)];
    for (const sc of sentCands) {
      const cleanSc = String(sc || '').trim();
      if (!cleanSc) continue;
      if (cleanSc === trimmedTargetSentence) continue;
      const lowerSc = cleanSc.toLowerCase();
      if (sentenceSet.has(lowerSc)) continue;
      sentenceSet.add(lowerSc);
      sentenceAlternatives.push(cleanSc);
      if (sentenceAlternatives.length >= 4) break;
    }
  }

  const result = {
    word: cleanWord,
    alignedSource: alignedSource || pivotTerms[0] || '',
    alternatives: mergeAlternatives(cleanWord, collected, 12),
    sentenceAlternatives
  };

  setCache(cacheKey, result);
  return result;
}

const MAX_ALIGN_CACHE = 300;
const alignCache = new Map();

async function alignWord({ word, sourceLang = 'AUTO', targetLang = 'ZH-HANS' } = {}) {
  const cleanWord = String(word || '').trim();
  if (!cleanWord) {
    return { word: '', candidates: [] };
  }

  const sl = toGtxLang(sourceLang);
  const tl = toGtxLang(targetLang);
  const cacheKey = `${sl}|${tl}|${cleanWord.toLowerCase()}`;

  if (alignCache.has(cacheKey)) {
    const cached = alignCache.get(cacheKey);
    alignCache.delete(cacheKey);
    alignCache.set(cacheKey, cached);
    return cached;
  }

  const data = await gtxQuery(sl, tl, cleanWord, ['t', 'bd', 'at']);
  const seen = new Set();
  const candidates = [];

  const pushCandidate = (val) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  if (data) {
    pushCandidate(extractGtxPrimaryText(data));
    for (const a of extractGtxAtList(data)) {
      pushCandidate(a);
    }
    if (Array.isArray(data[1])) {
      for (const group of data[1]) {
        if (Array.isArray(group) && Array.isArray(group[1])) {
          for (const w of group[1]) {
            pushCandidate(w);
          }
        }
      }
    }
  }

  const result = {
    word: cleanWord,
    candidates: candidates.slice(0, 24)
  };

  if (alignCache.has(cacheKey)) alignCache.delete(cacheKey);
  alignCache.set(cacheKey, result);
  if (alignCache.size > MAX_ALIGN_CACHE) {
    const oldest = alignCache.keys().next().value;
    alignCache.delete(oldest);
  }
  return result;
}

module.exports = {
  getWordAlternatives,
  alignWord
};
