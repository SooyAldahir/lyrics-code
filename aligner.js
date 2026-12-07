import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const DEFAULT_MODEL_PATH = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  'models',
  'ggml-small.bin'
);

/**
 * Run a subprocess and capture stdout/stderr cleanly.
 */
function runProc(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const JA_PARTICLE_RE = /^[のはがをにへとでもやかよねぞぜてだな]$/;
const JA_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('ja', { granularity: 'word' })
  : null;

/**
 * Normalize text for phonetic/fuzzy word matching across languages (ES/EN/JA/CJK/etc.).
 */
function normalizeWord(w) {
  return (w || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function segmentCjkWordsWithRanges(text) {
  if (!JA_SEGMENTER || !CJK_CHAR_RE.test(text)) {
    return [{ text, from: 0, to: text.length }];
  }
  const parts = [];
  for (const seg of JA_SEGMENTER.segment(text)) {
    const s = seg.segment;
    if (!s.trim()) continue;
    const norm = normalizeWord(s);
    if (seg.isWordLike || norm.length > 0) {
      parts.push({ text: s, from: seg.index, to: seg.index + s.length });
    }
  }
  if (parts.length <= 1) return parts;
  const compact = [];
  for (const p of parts) {
    if (compact.length > 0 && JA_PARTICLE_RE.test(p.text)) {
      const prev = compact[compact.length - 1];
      prev.text += p.text;
      prev.to = p.to;
    } else {
      compact.push({ ...p });
    }
  }
  return compact;
}

function tokenizeLineWords(lineText) {
  const cleaned = (lineText || '')
    .replace(/^\s*\[[^\]]+\]\s*$/, '') // skip section headers like [Chorus]
    .replace(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*/, ''); // strip LRC prefix

  const rawTokens = cleaned.trim().split(/\s+/).filter(Boolean);
  const words = [];
  for (const raw of rawTokens) {
    if (CJK_CHAR_RE.test(raw) && raw.length >= 3) {
      for (const seg of segmentCjkWordsWithRanges(raw)) {
        const norm = normalizeWord(seg.text);
        if (norm.length > 0) words.push({ raw: seg.text, norm });
      }
    } else {
      const norm = normalizeWord(raw);
      if (norm.length > 0) {
        words.push({ raw, norm });
      }
    }
  }
  return words;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Uint16Array((m + 1) * (n + 1));
  const stride = n + 1;
  for (let i = 0; i <= m; i++) dp[i * stride] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i * stride + j] = Math.min(
        dp[(i - 1) * stride + j] + 1,
        dp[i * stride + (j - 1)] + 1,
        dp[(i - 1) * stride + (j - 1)] + cost
      );
    }
  }
  return dp[m * stride + n];
}

function wordSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Read 16kHz mono PCM WAV and compute 20ms RMS vocal-activity envelope.
 */
function computeVocalActivityEnvelope(wavPath) {
  const buf = fs.readFileSync(wavPath);
  // Find 'data' chunk in standard WAV header
  let offset = 12;
  let dataOffset = 44;
  let dataSize = buf.length - 44;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  const sampleRate = 16000;
  const totalSamples = Math.floor(dataSize / 2);
  const duration = totalSamples / sampleRate;
  const frameStep = 320; // 20ms per frame (50 fps)
  const frameRate = sampleRate / frameStep;
  const numFrames = Math.max(1, Math.floor(totalSamples / frameStep));
  const rms = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const startSample = f * frameStep;
    let sumSq = 0;
    for (let s = 0; s < frameStep; s++) {
      const bytePos = dataOffset + (startSample + s) * 2;
      if (bytePos + 1 >= buf.length) break;
      const sample = buf.readInt16LE(bytePos) / 32768;
      sumSq += sample * sample;
    }
    rms[f] = Math.sqrt(sumSq / frameStep);
  }

  // Adaptive threshold: max(noiseFloor * 2.2, p75 * 0.28, 0.015)
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const p20 = sorted[Math.floor(sorted.length * 0.2)] || 0.002;
  const p85 = sorted[Math.floor(sorted.length * 0.85)] || 0.05;
  const threshold = Math.max(p20 * 2.4, p85 * 0.24, 0.012);

  // Smooth hangover (140ms = 7 frames) so short consonant gaps stay active
  const active = new Uint8Array(numFrames);
  let hang = 0;
  for (let f = 0; f < numFrames; f++) {
    if (rms[f] >= threshold) {
      hang = 7;
      active[f] = 1;
    } else if (hang > 0) {
      hang--;
      active[f] = 1;
    }
  }

  return { duration, frameRate, numFrames, rms, active, threshold };
}

/**
 * Extract active vocal intervals [start, end] within [winStart, winEnd].
 */
function getActiveIntervalsInWindow(env, winStart, winEnd) {
  const fStart = Math.max(0, Math.floor(winStart * env.frameRate));
  const fEnd = Math.min(env.numFrames - 1, Math.ceil(winEnd * env.frameRate));
  const intervals = [];
  let inRun = false;
  let runStart = 0;

  for (let f = fStart; f <= fEnd; f++) {
    if (env.active[f] && !inRun) {
      inRun = true;
      runStart = f / env.frameRate;
    } else if (!env.active[f] && inRun) {
      inRun = false;
      const runEnd = f / env.frameRate;
      if (runEnd - runStart >= 0.08) {
        intervals.push([Math.max(winStart, runStart), Math.min(winEnd, runEnd)]);
      }
    }
  }
  if (inRun) {
    const runEnd = Math.min(winEnd, (fEnd + 1) / env.frameRate);
    if (runEnd - runStart >= 0.08) {
      intervals.push([Math.max(winStart, runStart), runEnd]);
    }
  }

  // Merge intervals separated by tiny pauses (< 0.22s)
  const merged = [];
  for (const iv of intervals) {
    if (merged.length > 0 && iv[0] - merged[merged.length - 1][1] < 0.22) {
      merged[merged.length - 1][1] = iv[1];
    } else {
      merged.push([...iv]);
    }
  }
  return merged;
}

/**
 * Reconstruct clean word-level timestamps from whisper-cli -ojf JSON output.
 */
function extractAsrWords(whisperJson, vocalEnv) {
  const segments = whisperJson?.transcription || [];
  const words = [];

  for (const seg of segments) {
    const segFrom = (seg.offsets?.from ?? 0) / 1000;
    const segTo = (seg.offsets?.to ?? 0) / 1000;
    const tokens = seg.tokens || [];

    let currentWord = null;

    const pushTimedWord = (rawStr, norm, start, end, prob) => {
      if (!norm) return;
      let s = start;
      let e = end;
      if (e <= s) e = s + 0.14;
      const f0 = Math.max(0, Math.floor((s - 0.05) * vocalEnv.frameRate));
      const f1 = Math.min(vocalEnv.numFrames - 1, Math.ceil((e + 0.05) * vocalEnv.frameRate));
      let maxRms = 0;
      for (let f = f0; f <= f1; f++) {
        if (vocalEnv.rms[f] > maxRms) maxRms = vocalEnv.rms[f];
      }
      if (maxRms >= vocalEnv.threshold * 0.45) {
        words.push({
          raw: rawStr.trim(),
          norm,
          start: Math.max(0, s),
          end: Math.min(vocalEnv.duration, e),
          prob
        });
      }
    };

    const flushWord = () => {
      if (!currentWord) return;
      const rawTrim = currentWord.raw.trim();
      const norm = normalizeWord(rawTrim);
      const avgProb = currentWord.probSum / Math.max(1, currentWord.tokenCount);

      if (norm.length > 0 && CJK_CHAR_RE.test(rawTrim) && !/\s/.test(rawTrim) && rawTrim.length >= 3 && JA_SEGMENTER) {
        const pieceRanges = [];
        let cursor = 0;
        const rawFull = currentWord.pieces.map((p) => p.txt).join('');
        for (const p of currentWord.pieces) {
          pieceRanges.push({ start: p.start, end: p.end, from: cursor, to: cursor + p.txt.length });
          cursor += p.txt.length;
        }
        const leadTrim = rawFull.length - rawFull.trimStart().length;
        for (const seg of segmentCjkWordsWithRanges(rawTrim)) {
          const segNorm = normalizeWord(seg.text);
          if (!segNorm) continue;
          const absFrom = leadTrim + seg.from;
          const absTo = leadTrim + seg.to;
          let sTime = Infinity;
          let eTime = -Infinity;
          for (const pr of pieceRanges) {
            if (pr.to > absFrom && pr.from < absTo) {
              if (pr.start < sTime) sTime = pr.start;
              if (pr.end > eTime) eTime = pr.end;
            }
          }
          if (!Number.isFinite(sTime)) sTime = currentWord.start;
          if (!Number.isFinite(eTime)) eTime = currentWord.end;
          pushTimedWord(seg.text, segNorm, sTime, eTime, avgProb);
        }
      } else if (norm.length > 0) {
        pushTimedWord(rawTrim, norm, currentWord.start, currentWord.end, avgProb);
      }
      currentWord = null;
    };

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tok = tokens[tIdx];
      const txt = tok.text || '';
      // Skip special control / non-speech tokens
      if (/^\[_.*\]$/.test(txt.trim()) || /^\[.*\]$/.test(txt.trim()) || /^\(.*\)$/.test(txt.trim())) {
        continue;
      }

      const rawFrom = (tok.offsets?.from ?? segFrom * 1000) / 1000;
      const rawTo = (tok.offsets?.to ?? segTo * 1000) / 1000;
      const rawDur = Math.max(0.08, rawTo - rawFrom);

      // Authoritative DTW acoustic timestamp (in 10ms frames) when available
      let tStart = rawFrom;
      let tEnd = rawTo;
      if (typeof tok.t_dtw === 'number' && tok.t_dtw >= 0) {
        const dtwSec = tok.t_dtw * 0.01;
        // Look ahead for next token's DTW timestamp to bound token end cleanly
        let nextDtwSec = null;
        for (let k = tIdx + 1; k < tokens.length; k++) {
          if (typeof tokens[k].t_dtw === 'number' && tokens[k].t_dtw >= 0) {
            nextDtwSec = tokens[k].t_dtw * 0.01;
            break;
          }
        }
        tStart = Math.max(0, dtwSec);
        tEnd = nextDtwSec !== null && nextDtwSec > tStart
          ? Math.min(tStart + 0.85, nextDtwSec)
          : tStart + Math.min(0.45, rawDur);
      }

      const startsWithSpace = /^\s/.test(txt);
      const isPurePunct = /^[^\w\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]+$/.test(txt.trim());

      if (isPurePunct) {
        flushWord();
        continue;
      }

      if (startsWithSpace || !currentWord) {
        flushWord();
        currentWord = {
          raw: txt,
          start: tStart,
          end: tEnd,
          probSum: tok.p ?? 0.5,
          tokenCount: 1,
          pieces: [{ txt, start: tStart, end: tEnd }]
        };
      } else {
        currentWord.raw += txt;
        currentWord.end = Math.max(currentWord.end, tEnd);
        currentWord.probSum += tok.p ?? 0.5;
        currentWord.tokenCount += 1;
        currentWord.pieces.push({ txt, start: tStart, end: tEnd });
      }
    }
    flushWord();
  }

  // Enforce monotonic ordering
  for (let i = 1; i < words.length; i++) {
    if (words[i].start < words[i - 1].start) {
      words[i].start = words[i - 1].start;
    }
    if (words[i].end < words[i].start + 0.05) {
      words[i].end = Math.min(vocalEnv.duration, words[i].start + 0.08);
    }
  }

  return words;
}

/**
 * Global Needleman-Wunsch sequence alignment between target lyric words and ASR words.
 */
function forceAlignWordSequences(targetWords, asrWords) {
  const N = targetWords.length;
  const M = asrWords.length;
  if (N === 0 || M === 0) return new Array(N).fill(null);

  const SKIP_TARGET = -0.32;
  const SKIP_ASR = -0.22;

  const stride = M + 1;
  const dp = new Float32Array((N + 1) * (M + 1));
  const trace = new Uint8Array((N + 1) * (M + 1)); // 1: match/diag, 2: skip target (up), 3: skip asr (left)

  for (let i = 1; i <= N; i++) {
    dp[i * stride] = i * SKIP_TARGET;
    trace[i * stride] = 2;
  }
  for (let j = 1; j <= M; j++) {
    dp[j] = j * SKIP_ASR;
    trace[j] = 3;
  }

  for (let i = 1; i <= N; i++) {
    const tw = targetWords[i - 1].norm;
    for (let j = 1; j <= M; j++) {
      const aw = asrWords[j - 1].norm;
      const sim = wordSimilarity(tw, aw);
      let matchScore;
      if (sim >= 0.72) matchScore = 2.2 * sim;
      else if (sim >= 0.48) matchScore = 0.9 * sim;
      else matchScore = -0.9;

      const diag = dp[(i - 1) * stride + (j - 1)] + matchScore;
      const up = dp[(i - 1) * stride + j] + SKIP_TARGET;
      const left = dp[i * stride + (j - 1)] + SKIP_ASR;

      if (diag >= up && diag >= left) {
        dp[i * stride + j] = diag;
        trace[i * stride + j] = 1;
      } else if (up >= left) {
        dp[i * stride + j] = up;
        trace[i * stride + j] = 2;
      } else {
        dp[i * stride + j] = left;
        trace[i * stride + j] = 3;
      }
    }
  }

  // Backtrack
  const aligned = new Array(N).fill(null);
  let i = N;
  let j = M;
  while (i > 0 || j > 0) {
    const dir = trace[i * stride + j];
    if (i > 0 && j > 0 && dir === 1) {
      const sim = wordSimilarity(targetWords[i - 1].norm, asrWords[j - 1].norm);
      if (sim >= 0.45) {
        aligned[i - 1] = {
          ...asrWords[j - 1],
          similarity: sim,
          matched: true
        };
      }
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dir === 2)) {
      i--;
    } else {
      j--;
    }
  }

  return aligned;
}

/**
 * Distribute unaligned target words strictly inside active vocal intervals
 * between known anchor boundaries, respecting instrumental pauses and silences.
 */
function interpolateUnmatchedWords(targetWords, aligned, vocalEnv) {
  const N = targetWords.length;
  const result = aligned.map((a, idx) =>
    a
      ? { word: targetWords[idx].raw, start: a.start, end: a.end, matched: true, similarity: a.similarity }
      : null
  );

  let i = 0;
  while (i < N) {
    if (result[i]) {
      i++;
      continue;
    }

    // Find run [i .. j-1] of unmatched words
    let j = i;
    while (j < N && !result[j]) j++;

    const winStart = i > 0 ? result[i - 1].end + 0.02 : 0.05;
    const winEnd = j < N ? Math.max(winStart + 0.15, result[j].start - 0.02) : Math.max(winStart + 0.25, vocalEnv.duration - 0.15);

    // Find active vocal intervals inside [winStart, winEnd]
    let activeIntervals = getActiveIntervalsInWindow(vocalEnv, winStart, winEnd);
    if (activeIntervals.length === 0) {
      // Fallback: place in the center of the window if energy detector didn't catch quiet singing
      activeIntervals = [[winStart, winEnd]];
    }

    const totalActiveDur = activeIntervals.reduce((acc, iv) => acc + (iv[1] - iv[0]), 0) || 0.2;
    const weights = [];
    for (let k = i; k < j; k++) {
      weights.push(Math.max(2, targetWords[k].norm.length));
    }
    const wSum = weights.reduce((a, b) => a + b, 0) || 1;

    // Map cumulative proportional time onto the active intervals (skipping silent breaks!)
    const mapActiveFracToTime = (frac) => {
      const targetOffset = Math.max(0, Math.min(1, frac)) * totalActiveDur;
      let acc = 0;
      for (const iv of activeIntervals) {
        const len = iv[1] - iv[0];
        if (acc + len >= targetOffset - 1e-6) {
          return iv[0] + (targetOffset - acc);
        }
        acc += len;
      }
      return activeIntervals[activeIntervals.length - 1][1];
    };

    let cumW = 0;
    for (let k = i; k < j; k++) {
      const f0 = cumW / wSum;
      cumW += weights[k - i];
      const f1 = cumW / wSum;
      const wStart = mapActiveFracToTime(f0);
      const wEnd = Math.max(wStart + 0.08, mapActiveFracToTime(f1));
      result[k] = {
        word: targetWords[k].raw,
        start: Number(wStart.toFixed(3)),
        end: Number(Math.min(winEnd, wEnd).toFixed(3)),
        matched: false,
        similarity: 0
      };
    }

    i = j;
  }

  return result;
}

/**
 * Align an array of lyric lines against an audio file using Whisper ASR + Forced Alignment.
 * @param {object} params
 * @param {string} params.audioPath
 * @param {Array<{ lyricIndex: number, text: string }>} params.lyricLines
 * @param {string} [params.language='auto']
 * @param {string} [params.modelPath]
 */
export async function alignLyricsWithAudio({
  audioPath,
  lyricLines,
  language = 'auto',
  modelPath = DEFAULT_MODEL_PATH
}) {
  if (!fs.existsSync(audioPath)) {
    throw new Error(`Audio file not found: ${audioPath}`);
  }
  if (!fs.existsSync(modelPath)) {
    throw new Error(`Whisper model not found: ${modelPath}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrics-align-'));
  const rawWav = path.join(tmpDir, 'audio_16k.wav');
  const vocalWav = path.join(tmpDir, 'vocal_16k.wav');
  const outPrefix = path.join(tmpDir, 'whisper_out');

  try {
    // 1. Convert audio to 16kHz mono PCM WAV + vocal-band isolated WAV for music resilience
    const ffRaw = await runProc('ffmpeg', [
      '-y', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', rawWav
    ]);
    if (ffRaw.code !== 0) {
      throw new Error(`FFmpeg audio conversion failed: ${ffRaw.stderr.slice(-400)}`);
    }

    await runProc('ffmpeg', [
      '-y', '-i', rawWav,
      '-af', 'highpass=f=130,lowpass=f=4800,dynaudnorm=f=140:g=13',
      '-c:a', 'pcm_s16le', vocalWav
    ]);
    const analysisWav = fs.existsSync(vocalWav) ? vocalWav : rawWav;

    // 2. Compute vocal activity envelope (20ms resolution)
    const vocalEnv = computeVocalActivityEnvelope(analysisWav);

    // 3. Run whisper-cli with DTW word/token timestamps (try GPU first, fallback cleanly to CPU -ng)
    const dtwType = path.basename(modelPath).includes('base') ? 'base' : 'small';
    const baseWhisperArgs = [
      '-m', modelPath,
      '-f', analysisWav,
      '-l', language || 'auto',
      '-sow',
      '-nfa',
      '-dtw', dtwType,
      '-ojf',
      '-of', outPrefix
    ];

    let wRes = await runProc('whisper-cli', baseWhisperArgs);
    if (wRes.code !== 0 || !fs.existsSync(`${outPrefix}.json`)) {
      // Retry on CPU BLAS (-ng) if Metal GPU is unavailable in sandboxed environment
      wRes = await runProc('whisper-cli', [...baseWhisperArgs, '-ng']);
    }

    let asrWords = [];
    let detectedLang = language || 'auto';
    let asrText = '';

    if (fs.existsSync(`${outPrefix}.json`)) {
      const whisperJson = JSON.parse(fs.readFileSync(`${outPrefix}.json`, 'utf-8'));
      detectedLang = whisperJson?.result?.language || detectedLang;
      asrText = (whisperJson?.transcription || []).map((s) => s.text).join(' ').trim();
      asrWords = extractAsrWords(whisperJson, vocalEnv);
    }

    // 4. Flatten target lyric words with line back-references
    const targetWords = [];
    const lineWordSpans = [];
    for (const item of lyricLines) {
      const words = tokenizeLineWords(item.text);
      const startIdx = targetWords.length;
      words.forEach((w, wIdx) => {
        targetWords.push({
          ...w,
          lyricIndex: item.lyricIndex,
          wordInLine: wIdx
        });
      });
      lineWordSpans.push({
        lyricIndex: item.lyricIndex,
        text: item.text,
        startWordIdx: startIdx,
        wordCount: words.length
      });
    }

    // 5. Perform Global Sequence Forced Alignment + Active-Vocal Gap Interpolation
    let alignedRaw = forceAlignWordSequences(targetWords, asrWords);
    let wordTimings = interpolateUnmatchedWords(targetWords, alignedRaw, vocalEnv);

    let matchedCount = wordTimings.filter((w) => w.matched).length;
    let matchedRatio = targetWords.length > 0 ? matchedCount / targetWords.length : 0;

    // 5b. Rescue pass with lyric vocabulary prompt when loud instrumentals obscure Pass 1
    if (matchedRatio < 0.35 && targetWords.length >= 2) {
      const promptHint = lyricLines
        .map((l) => (l.text || '').trim())
        .filter(Boolean)
        .join(' ')
        .slice(0, 320)
        .trim();
      if (promptHint) {
        const rescuePrefix = `${outPrefix}_p2`;
        const rescueArgs = [
          '-m', modelPath,
          '-f', analysisWav,
          '-l', language && language !== 'auto' ? language : (detectedLang || 'auto'),
          '-sow',
          '-nfa',
          '-dtw', dtwType,
          '-nth', '0.78',
          '-lpt', '-1.4',
          '--prompt', promptHint,
          '-ojf',
          '-of', rescuePrefix
        ];
        let p2Res = await runProc('whisper-cli', rescueArgs);
        if (p2Res.code !== 0 || !fs.existsSync(`${rescuePrefix}.json`)) {
          p2Res = await runProc('whisper-cli', [...rescueArgs, '-ng']);
        }
        if (fs.existsSync(`${rescuePrefix}.json`)) {
          const wJson2 = JSON.parse(fs.readFileSync(`${rescuePrefix}.json`, 'utf-8'));
          const asrWords2 = extractAsrWords(wJson2, vocalEnv);
          const aligned2 = forceAlignWordSequences(targetWords, asrWords2);
          const timings2 = interpolateUnmatchedWords(targetWords, aligned2, vocalEnv);
          const count2 = timings2.filter((w) => w.matched).length;
          const ratio2 = targetWords.length > 0 ? count2 / targetWords.length : 0;
          if (ratio2 > matchedRatio) {
            asrWords = asrWords2;
            asrText = (wJson2?.transcription || []).map((s) => s.text).join(' ').trim() || asrText;
            detectedLang = wJson2?.result?.language || detectedLang;
            wordTimings = timings2;
            matchedCount = count2;
            matchedRatio = ratio2;
          }
        }
      }
    }

    const lineAlignments = [];
    for (const span of lineWordSpans) {
      if (span.wordCount === 0) continue;
      const slice = wordTimings.slice(span.startWordIdx, span.startWordIdx + span.wordCount);
      const lineMatched = slice.filter((w) => w.matched).length;
      const confidence = Number((lineMatched / span.wordCount).toFixed(2));
      const startTime = slice[0].start;
      const endTime = Math.max(startTime + 0.2, slice[slice.length - 1].end);

      lineAlignments.push({
        lyricIndex: span.lyricIndex,
        sourceLyric: span.text,
        startTime: Number(startTime.toFixed(3)),
        endTime: Number(endTime.toFixed(3)),
        confidence,
        status: lineMatched > 0 ? 'aligned' : asrWords.length > 0 ? 'interpolated' : 'energy-vad',
        words: slice
      });
    }

    // Ensure strictly non-overlapping sequential line start times
    for (let i = 1; i < lineAlignments.length; i++) {
      const prev = lineAlignments[i - 1];
      const curr = lineAlignments[i];
      if (curr.startTime < prev.startTime + 0.15) {
        curr.startTime = Number((prev.startTime + 0.15).toFixed(3));
      }
      if (prev.endTime > curr.startTime - 0.03) {
        prev.endTime = Number(Math.max(prev.startTime + 0.15, curr.startTime - 0.03).toFixed(3));
      }
      if (curr.endTime < curr.startTime + 0.18) {
        curr.endTime = Number(Math.min(vocalEnv.duration, curr.startTime + 0.25).toFixed(3));
      }
    }

    return {
      id: crypto.randomBytes(4).toString('hex'),
      language: detectedLang,
      method: asrWords.length > 0 ? 'whisper-forced-alignment' : 'vocal-energy-vad',
      duration: Number(vocalEnv.duration.toFixed(3)),
      recognizedWordsCount: asrWords.length,
      matchedWordsCount: matchedCount,
      totalLyricWords: targetWords.length,
      matchedRatio: Number(matchedRatio.toFixed(2)),
      asrText,
      lineAlignments
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
