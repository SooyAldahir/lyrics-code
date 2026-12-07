import { load as loadYaml } from 'js-yaml';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { alignLyricsWithAudio } from './aligner.js';

const LRCLIB_BASE = 'https://lrclib.net';
const USER_AGENT = 'LyricsAsSourceCode/1.3.0 (https://github.com/local/lyrics-as-code)';

const ALLOWED_PREVIEW_HOSTS = new Set([
  'audio-ssl.itunes.apple.com',
  'cdnt-preview.dzcdn.net',
  'e-cdns-preview-d.dzcdn.net',
  'cdns-preview-0.dzcdn.net',
  'cdns-preview-1.dzcdn.net',
  'cdns-preview-2.dzcdn.net',
  'cdns-preview-3.dzcdn.net',
  'cdns-preview-4.dzcdn.net',
  'cdns-preview-5.dzcdn.net',
  'cdns-preview-6.dzcdn.net',
  'cdns-preview-7.dzcdn.net',
  'cdns-preview-8.dzcdn.net',
  'cdns-preview-9.dzcdn.net',
  'cdns-preview-a.dzcdn.net',
  'cdns-preview-b.dzcdn.net',
  'cdns-preview-c.dzcdn.net',
  'cdns-preview-d.dzcdn.net',
  'cdns-preview-e.dzcdn.net',
  'cdns-preview-f.dzcdn.net'
]);

export function isAllowedPreviewUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (ALLOWED_PREVIEW_HOSTS.has(u.hostname)) return true;
    if (u.hostname.endsWith('.dzcdn.net') && u.pathname.includes('preview')) return true;
    if (u.hostname.endsWith('.itunes.apple.com')) return true;
    return false;
  } catch {
    return false;
  }
}

function normStr(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlapScore(a, b) {
  const na = normStr(a);
  const nb = normStr(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1.0;
  const setA = new Set(na.split(' '));
  const setB = new Set(nb.split(' '));
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  return (2 * inter) / (setA.size + setB.size);
}

async function fetchJsonWithRetry(url, headers = {}, retries = 1) {
  const res = await fetch(url, { headers });
  if ((res.status === 429 || res.status === 503) && retries > 0) {
    const retryAfter = parseFloat(res.headers.get('retry-after') || '1.5');
    const waitMs = Math.min(5000, Math.max(500, retryAfter * 1000)) + Math.random() * 250;
    await new Promise((r) => setTimeout(r, waitMs));
    return fetchJsonWithRetry(url, headers, retries - 1);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

async function searchItunesCatalog(track, artist) {
  const term = [track, artist].filter(Boolean).join(' ').trim();
  if (!term) return [];
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=12`;
    const json = await fetchJsonWithRetry(url);
    return (json.results || [])
      .filter((r) => r.previewUrl)
      .map((r) => ({
        source: 'itunes',
        trackName: r.trackName || '',
        artistName: r.artistName || '',
        albumName: r.collectionName || '',
        duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : null,
        artworkUrl: (r.artworkUrl100 || r.artworkUrl60 || '').replace('100x100bb', '600x600bb'),
        previewUrl: r.previewUrl,
        previewDuration: 30
      }));
  } catch {
    return [];
  }
}

async function searchDeezerCatalog(track, artist) {
  const q = [track, artist].filter(Boolean).join(' ').trim();
  if (!q) return [];
  try {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=12`;
    const json = await fetchJsonWithRetry(url);
    return (json.data || [])
      .filter((r) => r.preview)
      .map((r) => ({
        source: 'deezer',
        trackName: r.title || '',
        artistName: r.artist?.name || '',
        albumName: r.album?.title || '',
        duration: r.duration || null,
        artworkUrl: r.album?.cover_big || r.album?.cover_medium || r.album?.cover || '',
        previewUrl: r.preview,
        previewDuration: 30
      }));
  } catch {
    return [];
  }
}

async function searchLrclib(track, artist) {
  const params = new URLSearchParams();
  if (track) params.set('track_name', track);
  if (artist) params.set('artist_name', artist);

  const headers = { 'User-Agent': USER_AGENT, 'Lrclib-Client': USER_AGENT };
  let results = await fetchJsonWithRetry(`${LRCLIB_BASE}/api/search?${params.toString()}`, headers);

  if ((!Array.isArray(results) || results.length === 0) && track) {
    const fallbackParams = new URLSearchParams({
      q: [track, artist].filter(Boolean).join(' ')
    });
    results = await fetchJsonWithRetry(`${LRCLIB_BASE}/api/search?${fallbackParams.toString()}`, headers);
  }
  return Array.isArray(results) ? results : [];
}

function matchBestCatalogItem(lrcRec, catalogItems) {
  let best = null;
  let bestScore = -1;
  for (const item of catalogItems) {
    const tSim = tokenOverlapScore(lrcRec.trackName, item.trackName);
    const aSim = tokenOverlapScore(lrcRec.artistName, item.artistName);
    const alSim = tokenOverlapScore(lrcRec.albumName, item.albumName);
    let durScore = 0;
    if (lrcRec.duration && item.duration) {
      const diff = Math.abs(lrcRec.duration - item.duration);
      durScore = diff <= 3 ? 0.5 : diff <= 8 ? 0.2 : -0.35;
    }
    const sourceBonus = item.source === 'itunes' ? 0.05 : 0;
    const score = tSim * 2.0 + aSim * 1.8 + alSim * 0.4 + durScore + sourceBonus;
    if (score > bestScore && tSim >= 0.35) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/**
 * Search LRCLIB + authorized catalog previews (iTunes & Deezer),
 * prioritizing hasWordSync -> syncedLyrics -> plainLyrics.
 */
export async function searchMusicAndLyrics({ track, artist = '' }) {
  const cleanTrack = (track || '').trim();
  const cleanArtist = (artist || '').trim();
  if (!cleanTrack) {
    throw new Error('Debes ingresar el nombre de la canción.');
  }

  const [lrcRecords, itunesItems, deezerItems] = await Promise.all([
    searchLrclib(cleanTrack, cleanArtist),
    searchItunesCatalog(cleanTrack, cleanArtist),
    searchDeezerCatalog(cleanTrack, cleanArtist)
  ]);

  const catalogItems = [...itunesItems, ...deezerItems];

  const mapped = lrcRecords.map((rec) => {
    const match = matchBestCatalogItem(rec, catalogItems);
    const hasSynced = Boolean(rec.syncedLyrics && rec.syncedLyrics.trim());
    const hasPlain = Boolean(rec.plainLyrics && rec.plainLyrics.trim());
    const hasWordSync = Boolean(rec.hasWordSync);

    const tSim = tokenOverlapScore(cleanTrack, rec.trackName);
    const aSim = cleanArtist ? tokenOverlapScore(cleanArtist, rec.artistName) : 0.5;
    const durationDeltaSec =
      match?.duration && rec.duration ? Math.abs(rec.duration - match.duration) : null;

    // Priority ranking: WordSync > Synced > Plain > Instrumental, combined with query relevance
    const syncPriority = hasWordSync ? 30 : hasSynced ? 20 : hasPlain ? 8 : 0;
    const relevance = tSim * 12 + aSim * 10 + (match ? 2 : 0) - (durationDeltaSec && durationDeltaSec > 8 ? 2 : 0);

    return {
      lrclibId: rec.id,
      trackName: rec.trackName || rec.name || '',
      artistName: rec.artistName || '',
      albumName: rec.albumName || match?.albumName || 'Desconocido',
      duration: rec.duration || match?.duration || 0,
      catalogDuration: match?.duration || null,
      durationDeltaSec: durationDeltaSec !== null ? Number(durationDeltaSec.toFixed(1)) : null,
      durationMismatch: durationDeltaSec !== null && durationDeltaSec > 5,
      artworkUrl: match?.artworkUrl || null,
      previewUrl: match?.previewUrl || null,
      previewSource: match?.source || null,
      previewDuration: match?.previewDuration || 30,
      instrumental: Boolean(rec.instrumental),
      hasWordSync,
      hasSyncedLyrics: hasSynced,
      hasPlainLyrics: hasPlain,
      rankScore: syncPriority + relevance
    };
  });

  mapped.sort((a, b) => b.rankScore - a.rankScore);

  return {
    query: { track: cleanTrack, artist: cleanArtist },
    results: mapped,
    catalogFallback:
      mapped.length === 0
        ? catalogItems.slice(0, 6).map((c) => ({
            lrclibId: null,
            trackName: c.trackName,
            artistName: c.artistName,
            albumName: c.albumName,
            duration: c.duration || 0,
            catalogDuration: c.duration || null,
            durationDeltaSec: null,
            durationMismatch: false,
            artworkUrl: c.artworkUrl,
            previewUrl: c.previewUrl,
            previewSource: c.source,
            previewDuration: c.previewDuration,
            instrumental: false,
            hasWordSync: false,
            hasSyncedLyrics: false,
            hasPlainLyrics: false
          }))
        : []
  };
}

/**
 * Parse LRC text ([mm:ss.xx] and optional enhanced <mm:ss.xx> word tags) without inventing timestamps.
 */
export function parseSyncedLrc(syncedLyrics, totalDuration = 0) {
  if (!syncedLyrics || !syncedLyrics.trim()) return [];
  const rawLines = syncedLyrics.split(/\r?\n/);
  const parsed = [];

  for (const raw of rawLines) {
    const lineMatch = raw.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/);
    if (!lineMatch) continue;
    const mins = parseInt(lineMatch[1], 10);
    const secs = parseInt(lineMatch[2], 10);
    const msStr = lineMatch[3] || '0';
    const ms = parseInt(msStr.padEnd(3, '0'), 10);
    const startTime = Number((mins * 60 + secs + ms / 1000).toFixed(3));
    let body = lineMatch[4].trim();

    if (!body) continue; // blank instrumental pause marker in LRC

    // Check for enhanced LRC word tags: <mm:ss.xx>word
    const words = [];
    const wordTagRegex = /<(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?>\s*([^<]+)/g;
    let hasEnhancedWords = false;
    let m;
    while ((m = wordTagRegex.exec(body)) !== null) {
      hasEnhancedWords = true;
      const wStart =
        parseInt(m[1], 10) * 60 +
        parseInt(m[2], 10) +
        parseInt((m[3] || '0').padEnd(3, '0'), 10) / 1000;
      const wText = m[4].trim();
      if (wText) {
        words.push({ word: wText, start: Number(wStart.toFixed(3)), end: null, matched: true });
      }
    }

    if (hasEnhancedWords) {
      body = words.map((w) => w.word).join(' ');
      for (let i = 0; i < words.length; i++) {
        words[i].end =
          i + 1 < words.length
            ? Math.max(words[i].start + 0.06, words[i + 1].start)
            : words[i].start + 0.35;
      }
    }

    parsed.push({
      lyricIndex: parsed.length + 1,
      text: body,
      startTime,
      endTime: null,
      words
    });
  }

  for (let i = 0; i < parsed.length; i++) {
    const curr = parsed[i];
    const next = parsed[i + 1];
    const fallbackEnd = totalDuration > curr.startTime ? Math.min(totalDuration, curr.startTime + 4.0) : curr.startTime + 3.2;
    curr.endTime = next
      ? Number(Math.max(curr.startTime + 0.25, Math.min(curr.startTime + 6.5, next.startTime - 0.04)).toFixed(3))
      : Number(fallbackEnd.toFixed(3));
    if (curr.words.length > 0) {
      const lastW = curr.words[curr.words.length - 1];
      lastW.end = Math.max(lastW.start + 0.08, Math.min(curr.endTime, lastW.start + 0.45));
    }
  }

  return parsed;
}

/**
 * Parse LRCLIB `lyricsfile` YAML when `hasWordSync === true` to extract exact word-level timings.
 */
export function parseLyricsfileWordSync(lyricsfileYaml) {
  if (!lyricsfileYaml) return [];
  const doc = loadYaml(lyricsfileYaml);
  if (!doc || !Array.isArray(doc.lines)) return [];

  const out = [];
  for (const ln of doc.lines) {
    const text = (ln.text || '').trim();
    if (!text) continue;
    const startTime = typeof ln.start_ms === 'number' ? Number((ln.start_ms / 1000).toFixed(3)) : null;
    if (startTime === null) continue;
    const endTime =
      typeof ln.end_ms === 'number'
        ? Number(Math.max(startTime + 0.15, ln.end_ms / 1000).toFixed(3))
        : Number((startTime + 2.5).toFixed(3));

    const words = [];
    if (Array.isArray(ln.words)) {
      for (let wIdx = 0; wIdx < ln.words.length; wIdx++) {
        const w = ln.words[wIdx];
        const wText = (w.text || '').trim();
        if (!wText || typeof w.start_ms !== 'number') continue;
        const wStart = Number((w.start_ms / 1000).toFixed(3));
        const nextW = ln.words[wIdx + 1];
        const wEnd =
          typeof w.end_ms === 'number'
            ? Number((w.end_ms / 1000).toFixed(3))
            : nextW && typeof nextW.start_ms === 'number'
              ? Number(Math.max(wStart + 0.04, nextW.start_ms / 1000).toFixed(3))
              : Number(Math.max(wStart + 0.06, endTime).toFixed(3));

        words.push({
          word: wText,
          start: wStart,
          end: wEnd,
          matched: true
        });
      }
    }

    out.push({
      lyricIndex: out.length + 1,
      text,
      startTime,
      endTime,
      words
    });
  }

  return out;
}

/**
 * Fetch a full LRCLIB record by ID and extract structured sync lines without inventing timestamps.
 */
export async function getLrclibTrackById(lrclibId) {
  const headers = { 'User-Agent': USER_AGENT, 'Lrclib-Client': USER_AGENT };
  const rec = await fetchJsonWithRetry(`${LRCLIB_BASE}/api/get/${encodeURIComponent(lrclibId)}`, headers);

  let syncMode = 'none';
  let lines = [];

  if (rec.hasWordSync && rec.lyricsfile) {
    try {
      lines = parseLyricsfileWordSync(rec.lyricsfile);
      if (lines.length > 0 && lines.some((l) => l.words && l.words.length > 0)) {
        syncMode = 'word';
      }
    } catch {
      lines = [];
    }
  }

  if (lines.length === 0 && rec.syncedLyrics && rec.syncedLyrics.trim()) {
    lines = parseSyncedLrc(rec.syncedLyrics, rec.duration || 0);
    if (lines.length > 0) {
      syncMode = lines.some((l) => l.words && l.words.length > 0) ? 'word' : 'line';
    }
  }

  if (lines.length === 0 && rec.plainLyrics && rec.plainLyrics.trim()) {
    syncMode = 'unsynced';
  }

  return {
    lrclibId: rec.id,
    trackName: rec.trackName || rec.name || '',
    artistName: rec.artistName || '',
    albumName: rec.albumName || '',
    duration: rec.duration || 0,
    instrumental: Boolean(rec.instrumental),
    hasWordSync: syncMode === 'word',
    hasSyncedLyrics: syncMode === 'word' || syncMode === 'line',
    hasPlainLyrics: Boolean(rec.plainLyrics && rec.plainLyrics.trim()),
    syncMode, // 'word' | 'line' | 'unsynced' | 'none'
    plainLyrics: rec.plainLyrics || '',
    syncedLyrics: rec.syncedLyrics || '',
    lines
  };
}

/**
 * Download an authorized catalog preview audio URL to a local file.
 */
export async function downloadAuthorizedPreview(previewUrl, destPath) {
  if (!isAllowedPreviewUrl(previewUrl)) {
    throw new Error('La URL de audio no pertenece a una fuente de preview autorizada.');
  }
  const res = await fetch(previewUrl);
  if (!res.ok) {
    throw new Error(`No se pudo descargar el preview autorizado (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

/**
 * Slice any authorized audio file cleanly to [startSec, endSec] via FFmpeg.
 */
export function sliceAudioFragment(inputPath, outputPath, startSec, endSec) {
  return new Promise((resolve, reject) => {
    const dur = Math.max(0.5, endSec - startSec);
    const isWav = outputPath.toLowerCase().endsWith('.wav');
    const args = [
      '-y',
      '-i', inputPath,
      '-ss', startSec.toFixed(3),
      '-t', dur.toFixed(3),
      '-vn',
      ...(isWav
        ? ['-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le']
        : ['-c:a', 'aac', '-b:a', '192k']),
      outputPath
    ];
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => (err += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(outputPath);
      else reject(new Error(`FFmpeg fragment slice failed (${code}): ${err.slice(-400)}`));
    });
  });
}

/**
 * Align a 30s authorized catalog preview audio against full-song LRCLIB lines
 * using Whisper + Forced Alignment to locate which exact LRCLIB verses appear in the preview!
 */
export async function alignPreviewWithLrclib({ previewUrl, lrclibLines, language = 'auto' }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-align-'));
  const audioFile = path.join(tmpDir, 'preview.m4a');
  try {
    await downloadAuthorizedPreview(previewUrl, audioFile);
    // Align preview audio against all LRCLIB lyric lines; matched words identify the exact preview window!
    const indexedLines = lrclibLines.map((l, idx) => ({
      lyricIndex: idx + 1,
      text: l.text
    }));
    const fullAlign = await alignLyricsWithAudio({
      audioPath: audioFile,
      lyricLines: indexedLines,
      language
    });

    // Keep only lines that actually received matched words inside this 30s preview!
    const matchedLines = fullAlign.lineAlignments.filter((al) => al.status === 'aligned' && al.confidence >= 0.25);
    if (matchedLines.length === 0) {
      return {
        matched: false,
        method: 'no-lyric-match-in-preview',
        asrText: fullAlign.asrText,
        language: fullAlign.language,
        duration: fullAlign.duration,
        lines: []
      };
    }

    const firstMatchedIdx = matchedLines[0].lyricIndex;
    const lastMatchedIdx = matchedLines[matchedLines.length - 1].lyricIndex;

    // Slice contiguous range [firstMatchedIdx .. lastMatchedIdx] and merge LRCLIB's word-sync cadence when present!
    const contiguous = fullAlign.lineAlignments
      .filter((al) => al.lyricIndex >= firstMatchedIdx && al.lyricIndex <= lastMatchedIdx)
      .map((al, localIdx) => {
        const origLrc = lrclibLines[al.lyricIndex - 1];
        let words = al.words || [];
        // If LRCLIB had native wordSync timings, preserve its relative intra-line word rhythm inside the aligned span!
        if (origLrc?.words && origLrc.words.length > 0 && origLrc.endTime > origLrc.startTime) {
          const origSpan = Math.max(0.2, origLrc.endTime - origLrc.startTime);
          const alignedSpan = Math.max(0.2, al.endTime - al.startTime);
          words = origLrc.words.map((ow) => {
            const relStart = Math.max(0, Math.min(1, (ow.start - origLrc.startTime) / origSpan));
            const relEnd = Math.max(relStart + 0.02, Math.min(1, (ow.end - origLrc.startTime) / origSpan));
            return {
              word: ow.word,
              start: Number((al.startTime + relStart * alignedSpan).toFixed(3)),
              end: Number((al.startTime + relEnd * alignedSpan).toFixed(3)),
              matched: true
            };
          });
        }
        return {
          lyricIndex: localIdx + 1,
          originalLrcIndex: al.lyricIndex,
          sourceLyric: al.sourceLyric,
          startTime: al.startTime,
          endTime: al.endTime,
          confidence: al.confidence,
          status: origLrc?.words?.length ? 'aligned' : al.status,
          words
        };
      });

    const firstOrig = lrclibLines[firstMatchedIdx - 1];
    return {
      matched: true,
      method: 'preview-forced-alignment',
      language: fullAlign.language,
      duration: fullAlign.duration,
      asrText: fullAlign.asrText,
      estimatedSongStartSec: firstOrig ? firstOrig.startTime : null,
      lines: contiguous
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
