import {
  transformLyricsToCode,
  tokenizeEditedCode,
  buildCodeTimeline,
  extractLyricLinesForAlignment,
  sliceAlignmentsForFragment
} from './lyric-transformer.js';
import {
  analyzeAudioArrayBuffer,
  sampleAudioAtTime,
  sliceAudioAnalysis,
  sliceAnalysisPcmToWavBlob,
  LiveAudioBridge
} from './audio-analyzer.js';
import { SceneEngine, ANIMATION_STYLES, DEFAULT_ANIMATION_STYLE } from './scene-engine.js';
import { COLOR_PRESETS } from './code-renderer.js';

const previewCanvas = document.getElementById('preview-canvas');
const audioEl = document.getElementById('preview-audio');
const lyricsInput = document.getElementById('lyrics-input');
const codeEditor = document.getElementById('code-editor');
const lineCountBadge = document.getElementById('line-count-badge');
const scrubSlider = document.getElementById('scrub-slider');
const scrubLabel = document.getElementById('scrub-label');
const telemetryTime = document.getElementById('telemetry-time');
const telemetryBeats = document.getElementById('telemetry-beats');
const btnPlay = document.getElementById('btn-play');
const btnRestart = document.getElementById('btn-restart');
const btnTransform = document.getElementById('btn-transform');
const btnLoadDemo = document.getElementById('btn-load-demo');
const audioFileInput = document.getElementById('audio-file-input');
const audioNameEl = document.getElementById('audio-name');
const audioStatsEl = document.getElementById('audio-stats');
const waveformCanvas = document.getElementById('waveform-canvas');
const btnRenderMp4 = document.getElementById('btn-render-mp4');
const renderProgressWrap = document.getElementById('render-progress-wrap');
const renderProgressFill = document.getElementById('render-progress-fill');
const renderStatusText = document.getElementById('render-status-text');
const exportResultBox = document.getElementById('export-result-box');
const exportedVideo = document.getElementById('exported-video');
const downloadMp4Link = document.getElementById('download-mp4-link');
const playbackRateSelect = document.getElementById('playback-rate');
const alignLangSelect = document.getElementById('align-lang');
const btnAutoAlign = document.getElementById('btn-auto-align');
const btnResetAlign = document.getElementById('btn-reset-align');
const alignStatusEl = document.getElementById('align-status');
const syncMatchBadge = document.getElementById('sync-match-badge');
const syncListEl = document.getElementById('sync-list');

// Music Search & Fragment Elements
const searchTrackInput = document.getElementById('search-track');
const searchArtistInput = document.getElementById('search-artist');
const btnSearchMusic = document.getElementById('btn-search-music');
const searchStatusEl = document.getElementById('search-status');
const searchResultsEl = document.getElementById('search-results');
const fragmentPanel = document.getElementById('fragment-panel');
const selArtworkImg = document.getElementById('sel-artwork');
const selTitleEl = document.getElementById('sel-title');
const selArtistEl = document.getElementById('sel-artist');
const selAlbumEl = document.getElementById('sel-album');
const selSyncBadge = document.getElementById('sel-sync-badge');
const selAudioBadge = document.getElementById('sel-audio-badge');
const fragmentWarningEl = document.getElementById('fragment-warning');
const fragTimelineCanvas = document.getElementById('fragment-timeline-canvas');
const fragAvailableLabel = document.getElementById('frag-available-label');
const fragStartInput = document.getElementById('frag-start');
const fragEndInput = document.getElementById('frag-end');
const fragDurationLabel = document.getElementById('frag-duration-label');
const btnPlayFragment = document.getElementById('btn-play-fragment');
const btnApplyFragment = document.getElementById('btn-apply-fragment');
const btnPickLocalAudio = document.getElementById('btn-pick-local-audio');
const btnUseCatalogPreview = document.getElementById('btn-use-catalog-preview');

// Initialize 3D Engine (540x960 preview with pixelRatio up to 2 for crisp display)
const engine = new SceneEngine(previewCanvas, {
  width: 540,
  height: 960,
  pixelRatio: Math.min(window.devicePixelRatio || 1, 2)
});

const audioBridge = new LiveAudioBridge(audioEl);

const state = {
  compiledCode: null,
  timeline: null,
  audioAnalysis: null,
  rawAudioAnalysis: null,
  audioSourceMode: 'demo', // 'demo' | 'upload' | 'preview'
  previewUrl: null,
  uploadedAudioId: null,
  uploadedFile: null,
  duration: 28,
  currentTime: 0,
  isPlaying: false,
  rafId: null,
  palette: { ...COLOR_PRESETS.neonMatrix },
  typingSpeed: 1.0,
  durationOverride: 0,
  lineAlignments: null,
  globalAlignments: null,
  globalLyricsText: '',
  lyricSourceMode: 'demo', // 'demo' | 'lrclib' | 'manual'
  demoLyricsText: '',
  lastCompiledLyricsText: '',
  manualFragmentLyrics: false,
  fragmentSelectionTouched: false,
  codeManuallyEdited: false,
  pendingSeekTarget: null,
  isAligning: false,
  alignAbortController: null,
  audioLoadToken: 0,
  selectedTrack: null,
  lrclibDetail: null,
  previewAlignedLines: null,
  fragment: {
    start: 0,
    end: 28,
    active: false
  },
  sceneConfig: {
    bloomStrength: 0.58,
    crtIntensity: 0.42,
    dofAmount: 0.35,
    cameraIntensity: 1.0,
    animationStyle: DEFAULT_ANIMATION_STYLE
  }
};

function switchDockTab(tabId) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === tabId);
  });
}

// Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

function getEffectiveDuration() {
  if (state.durationOverride > 0) return state.durationOverride;
  if (state.audioAnalysis?.duration) return state.audioAnalysis.duration;
  return 28;
}

function rebuildTimeline() {
  const dur = getEffectiveDuration();
  state.duration = dur;
  scrubSlider.max = dur.toFixed(2);

  if (!state.compiledCode) {
    state.compiledCode = tokenizeEditedCode(codeEditor.value);
  }
  state.timeline = buildCodeTimeline(state.compiledCode, dur, state.audioAnalysis, {
    typingSpeedMultiplier: state.typingSpeed,
    lineAlignments: state.lineAlignments
  });
  lineCountBadge.textContent = `${state.timeline.lines.length} líneas`;
  renderSyncInspector();
  renderAtCurrentTime();
}

function normCompareText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canReuseAlignmentsForLyrics(alignments, extractedLines) {
  if (!Array.isArray(alignments) || alignments.length === 0) return false;
  if (alignments.length !== extractedLines.length) return false;
  let sameWords = 0;
  let totalWords = 0;
  for (let i = 0; i < extractedLines.length; i++) {
    const aWords = new Set(normCompareText(alignments[i].sourceLyric).split(' ').filter(Boolean));
    const bWords = normCompareText(extractedLines[i].text).split(' ').filter(Boolean);
    totalWords += Math.max(aWords.size, bWords.length);
    for (const w of bWords) {
      if (aWords.has(w)) sameWords++;
    }
  }
  return totalWords > 0 && sameWords / totalWords >= 0.55;
}

function buildManualLrcAlignmentsIfPresent(rawLyrics) {
  const extracted = extractLyricLinesForAlignment(rawLyrics);
  const timed = extracted.filter((l) => typeof l.lrcTime === 'number' && !Number.isNaN(l.lrcTime));
  if (extracted.length === 0 || timed.length < Math.max(2, Math.floor(extracted.length * 0.3))) {
    return null;
  }
  const totalDur = getFragmentSourceMaxDuration();
  const out = [];
  for (let i = 0; i < extracted.length; i++) {
    const cur = extracted[i];
    if (typeof cur.lrcTime !== 'number') continue;
    const next = extracted.slice(i + 1).find((x) => typeof x.lrcTime === 'number');
    const startTime = Math.max(0, cur.lrcTime);
    const endTime = next
      ? Math.max(startTime + 0.25, Math.min(startTime + 6.5, next.lrcTime - 0.04))
      : Math.max(startTime + 0.5, Math.min(totalDur || startTime + 4.0, startTime + 3.5));
    out.push({
      lyricIndex: cur.lyricIndex,
      sourceLyric: cur.text,
      startTime: Number(startTime.toFixed(3)),
      endTime: Number(endTime.toFixed(3)),
      confidence: 0.9,
      status: 'lrc',
      words: []
    });
  }
  return out;
}

let lyricsInputTimer = null;

function flushPendingManualLyrics() {
  if (lyricsInputTimer) {
    clearTimeout(lyricsInputTimer);
    lyricsInputTimer = null;
  }
  const cur = lyricsInput.value;
  if (cur !== state.lastCompiledLyricsText) {
    transformLyricsNow();
  }
}

function transformLyricsNow() {
  if (lyricsInputTimer) {
    clearTimeout(lyricsInputTimer);
    lyricsInputTimer = null;
  }
  const currentText = lyricsInput.value;
  const extracted = extractLyricLinesForAlignment(currentText);
  const matchesDemo =
    Boolean(state.demoLyricsText) && currentText.trim() === state.demoLyricsText.trim();

  if (!matchesDemo && state.lyricSourceMode !== 'lrclib') {
    state.lyricSourceMode = 'manual';
  } else if (state.lyricSourceMode === 'lrclib' && currentText.trim() !== (state.lastCompiledLyricsText || '').trim()) {
    // User pasted/edited their own lyrics over an LRCLIB result -> manual becomes authoritative!
    state.lyricSourceMode = 'manual';
  }

  const compiled = transformLyricsToCode(currentText);
  state.compiledCode = compiled;
  codeEditor.value = compiled.codeText;
  state.lastCompiledLyricsText = currentText;
  state.codeManuallyEdited = false;

  if (state.lyricSourceMode === 'manual') {
    if (state.fragment.active) {
      if (canReuseAlignmentsForLyrics(state.lineAlignments, extracted)) {
        state.lineAlignments = state.lineAlignments.map((al, i) => ({
          ...al,
          sourceLyric: extracted[i].text
        }));
      } else {
        state.lineAlignments = null;
        state.globalAlignments = null;
        state.globalLyricsText = currentText;
        state.manualFragmentLyrics = true;
      }
    } else {
      state.globalLyricsText = currentText;
      state.manualFragmentLyrics = false;
      if (canReuseAlignmentsForLyrics(state.globalAlignments, extracted)) {
        state.globalAlignments = state.globalAlignments.map((al, i) => ({
          ...al,
          sourceLyric: extracted[i].text
        }));
        state.lineAlignments = state.globalAlignments;
      } else {
        state.globalAlignments = null;
        state.lineAlignments = null;
      }
    }
    if (fragmentPanel && !fragmentPanel.classList.contains('hidden')) {
      selSyncBadge.textContent = currentText.trim() ? 'Letra manual' : 'Sin letra';
      selSyncBadge.className = 'sync-badge manual';
    }
  } else {
    if (!state.fragment.active) {
      state.globalLyricsText = currentText;
      if (canReuseAlignmentsForLyrics(state.globalAlignments, extracted)) {
        state.globalAlignments = state.globalAlignments.map((al, i) => ({
          ...al,
          sourceLyric: extracted[i].text
        }));
      } else {
        state.globalAlignments = null;
      }
    }
    if (canReuseAlignmentsForLyrics(state.lineAlignments, extracted)) {
      state.lineAlignments = state.lineAlignments.map((al, i) => ({
        ...al,
        sourceLyric: extracted[i].text
      }));
    } else {
      state.lineAlignments = null;
    }
  }

  rebuildTimeline();
}

function getMasterAudioTime() {
  if (audioEl.src && Number.isFinite(audioEl.currentTime)) {
    if (
      audioEl.seeking ||
      (state.pendingSeekTarget !== null && Math.abs(audioEl.currentTime - state.pendingSeekTarget) > 0.25)
    ) {
      return state.currentTime;
    }
    const offset = state.fragment.active ? state.fragment.start : 0;
    return Math.max(0, Math.min(state.duration, audioEl.currentTime - offset));
  }
  return state.currentTime;
}

function renderAtCurrentTime() {
  const t = state.isPlaying ? getMasterAudioTime() : state.currentTime;
  state.currentTime = t;
  let sample = sampleAudioAtTime(state.audioAnalysis, t);

  if (state.isPlaying) {
    const live = audioBridge.getLiveBands();
    if (live) {
      sample = {
        ...sample,
        bass: Math.max(sample.bass, live.bass),
        mid: Math.max(sample.mid, live.mid),
        high: Math.max(sample.high, live.high),
        rms: Math.max(sample.rms, live.rms)
      };
    }
  }

  engine.renderFrameAt(state.timeline, t, sample);
  scrubSlider.value = t.toFixed(2);
  scrubLabel.textContent = `${t.toFixed(2)}s`;
  telemetryTime.textContent = `${t.toFixed(2)}s / ${state.duration.toFixed(2)}s`;
  highlightActiveSyncRow(t);
  if (state.isPlaying && fragmentPanel && !fragmentPanel.classList.contains('hidden')) {
    drawFragmentTimeline();
  }
}

function highlightActiveSyncRow(t) {
  if (!syncListEl || !state.timeline?.lines) return;
  const activeCodeLine = state.timeline.lines.reduce(
    (acc, ln) => (t >= ln.startTime ? ln : acc),
    null
  );
  const activeLyricIdx = activeCodeLine?.lineIndex ?? -1;
  syncListEl.querySelectorAll('.sync-row').forEach((row) => {
    const rIdx = parseInt(row.dataset.lyricIndex, 10);
    row.classList.toggle('is-active', rIdx === activeLyricIdx);
  });
}

function ensureEditableAlignments() {
  if (state.lineAlignments && state.lineAlignments.length > 0) return state.lineAlignments;
  const lyricLines = extractLyricLinesForAlignment(lyricsInput.value);
  const tlLines = state.timeline?.lines || [];
  const seeded = lyricLines.map((item) => {
    const matching = tlLines.filter((l) => l.lineIndex === item.lyricIndex);
    const startTime = matching.length > 0 ? matching[0].startTime : 0;
    const endTime = matching.length > 0 ? matching[matching.length - 1].endTime : startTime + 1.0;
    return {
      lyricIndex: item.lyricIndex,
      sourceLyric: item.text,
      startTime: Number(startTime.toFixed(2)),
      endTime: Number(Math.max(startTime + 0.25, endTime).toFixed(2)),
      confidence: 0,
      status: 'estimated',
      words: []
    };
  });
  state.lineAlignments = seeded;
  return seeded;
}

function renderSyncInspector() {
  if (!syncListEl) return;
  const rows = ensureEditableAlignments();
  syncListEl.innerHTML = '';

  rows.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'sync-row';
    row.dataset.lyricIndex = String(item.lyricIndex);

    const statusLabel =
      item.status === 'aligned'
        ? 'Alineado'
        : item.status === 'manual'
          ? 'Manual'
          : item.status === 'interpolated'
            ? 'Interpolado'
            : 'Estimado';

    row.innerHTML = `
      <div class="sync-row-top">
        <span class="sync-lyric" title="${item.sourceLyric.replace(/"/g, '&quot;')}">${idx + 1}. ${item.sourceLyric}</span>
        <span class="sync-badge ${item.status}">${statusLabel}</span>
      </div>
      <div class="sync-row-controls">
        <button class="btn-mini" data-act="play" title="Escuchar desde aquí">▶</button>
        <button class="btn-mini" data-act="nudge-back" title="-0.10s">−0.1</button>
        <input class="sync-time-input" data-field="start" type="number" step="0.05" min="0" value="${item.startTime.toFixed(2)}" />
        <button class="btn-mini" data-act="nudge-fwd" title="+0.10s">+0.1</button>
        <button class="btn-mini" data-act="capture" title="Capturar tiempo actual del audio">📍</button>
        <span class="muted-text">→</span>
        <input class="sync-time-input" data-field="end" type="number" step="0.05" min="0" value="${item.endTime.toFixed(2)}" />
      </div>
    `;

    const applyTimes = (newStart, newEnd) => {
      item.startTime = Number(Math.max(0, Math.min(state.duration - 0.15, newStart)).toFixed(2));
      item.endTime = Number(Math.max(item.startTime + 0.18, Math.min(state.duration, newEnd)).toFixed(2));
      item.status = 'manual';
      item.words = []; // clear stale word offsets so manual window scales evenly
      if (Array.isArray(state.globalAlignments)) {
        const gIdx = item.globalLyricIndex ?? item.lyricIndex;
        const gTarget = state.globalAlignments.find((g) => g.lyricIndex === gIdx);
        if (gTarget) {
          const offset = state.fragment.active ? state.fragment.start : 0;
          gTarget.startTime = Number((item.startTime + offset).toFixed(2));
          gTarget.endTime = Number((item.endTime + offset).toFixed(2));
          gTarget.status = 'manual';
          gTarget.words = [];
        }
      }
      rebuildTimeline();
    };

    row.querySelector('[data-act="play"]').addEventListener('click', () => {
      const offset = state.fragment.active ? state.fragment.start : 0;
      const seekSceneT = Math.max(0, item.startTime - 0.15);
      state.currentTime = seekSceneT;
      audioEl.currentTime = offset + seekSceneT;
      if (!state.isPlaying) startPlayback();
      else renderAtCurrentTime();
    });

    row.querySelector('[data-act="nudge-back"]').addEventListener('click', () => {
      const dur = Math.max(0.2, item.endTime - item.startTime);
      const ns = Math.max(0, item.startTime - 0.1);
      applyTimes(ns, ns + dur);
    });

    row.querySelector('[data-act="nudge-fwd"]').addEventListener('click', () => {
      const dur = Math.max(0.2, item.endTime - item.startTime);
      const ns = item.startTime + 0.1;
      applyTimes(ns, ns + dur);
    });

    row.querySelector('[data-act="capture"]').addEventListener('click', () => {
      const nowT = getMasterAudioTime();
      const dur = Math.max(0.25, item.endTime - item.startTime);
      applyTimes(nowT, nowT + dur);
    });

    row.querySelector('[data-field="start"]').addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      if (!Number.isNaN(val)) applyTimes(val, Math.max(val + 0.2, item.endTime));
    });

    row.querySelector('[data-field="end"]').addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      if (!Number.isNaN(val)) applyTimes(item.startTime, val);
    });

    syncListEl.appendChild(row);
  });
}

function activateTouchedFragmentIfNeeded({ forceIfPanelVisible = false } = {}) {
  if (!fragmentPanel || fragmentPanel.classList.contains('hidden')) {
    return false;
  }
  const { totalDur, fStart, fEnd } = getFragmentSelection();
  const isSub = fStart > 0.05 || fEnd < totalDur - 0.5;
  if (!state.fragment.active && !forceIfPanelVisible && !state.fragmentSelectionTouched) {
    return false;
  }
  if (!state.fragment.active && !isSub) {
    return false;
  }
  const alreadySyncedToRange =
    state.fragment.active &&
    Math.abs(state.fragment.start - fStart) < 0.05 &&
    Math.abs(state.fragment.end - fEnd) < 0.05;
  if (alreadySyncedToRange) {
    return false;
  }

  const fragDur = Number((fEnd - fStart).toFixed(2));
  if (state.rawAudioAnalysis) {
    state.audioAnalysis = sliceAudioAnalysis(state.rawAudioAnalysis, fStart, fEnd);
    telemetryBeats.textContent = `BEATS: ${state.audioAnalysis.beats.length}`;
    drawWaveform(state.audioAnalysis);
  }
  state.fragment = { start: fStart, end: fEnd, active: true };
  state.duration = fragDur;
  state.currentTime = 0;
  if (audioEl.src) {
    state.pendingSeekTarget = fStart;
    audioEl.currentTime = fStart;
  }
  drawFragmentTimeline();
  rebuildTimeline();
  return true;
}

async function runForcedAlignment({ forceFragmentDirect = false } = {}) {
  flushPendingManualLyrics();
  activateTouchedFragmentIfNeeded({ forceIfPanelVisible: true });

  const curText = lyricsInput.value;
  const totalMaxDur = getFragmentSourceMaxDuration();
  const isFragmentSubRange =
    state.fragment.active &&
    state.fragment.end > state.fragment.start + 0.4 &&
    (state.fragment.start > 0.05 || state.fragment.end < totalMaxDur - 0.5);

  // ALWAYS synchronize strictly with the selected fragment when a sub-range is selected/active!
  const alignFragmentDirectly = Boolean(forceFragmentDirect) || isFragmentSubRange;

  const fullText = alignFragmentDirectly
    ? curText
    : state.lyricSourceMode === 'manual'
      ? curText
      : state.globalLyricsText && state.globalLyricsText.trim()
        ? state.globalLyricsText
        : curText;
  const lyricLines = extractLyricLinesForAlignment(fullText);
  if (lyricLines.length === 0) {
    alignStatusEl.textContent = 'Agrega primero la letra de la canción.';
    return;
  }
  if (state.alignAbortController) {
    state.alignAbortController.abort();
    state.alignAbortController = null;
  }
  const abortController = new AbortController();
  state.alignAbortController = abortController;
  state.isAligning = true;
  alignStatusEl.textContent = alignFragmentDirectly
    ? `Sincronizando solo fragmento ${formatDurationMMSS(state.fragment.start)}→${formatDurationMMSS(state.fragment.end)}...`
    : 'Analizando voz y ejecutando Forced Alignment...';
  syncMatchBadge.textContent = '...';

  try {
    const formData = new FormData();
    let clientSlicedWav = null;
    if (alignFragmentDirectly && state.rawAudioAnalysis) {
      clientSlicedWav = sliceAnalysisPcmToWavBlob(
        state.rawAudioAnalysis,
        state.fragment.start,
        state.fragment.end
      );
    }

    if (clientSlicedWav) {
      // Upload ONLY the selected fragment audio [fragment.start .. fragment.end] as 16kHz WAV!
      formData.append('audio', clientSlicedWav, 'fragment.wav');
      formData.append('clientSlicedFragment', 'true');
      formData.append('fragmentStart', String(state.fragment.start));
      formData.append('fragmentEnd', String(state.fragment.end));
    } else {
      if (state.audioSourceMode === 'upload' && state.uploadedFile) {
        formData.append('audio', state.uploadedFile);
      } else if (state.audioSourceMode === 'preview' && state.previewUrl) {
        formData.append('previewUrl', state.previewUrl);
      } else {
        formData.append('useDemoAudio', 'true');
      }
      if (alignFragmentDirectly) {
        formData.append('fragmentStart', String(state.fragment.start));
        formData.append('fragmentEnd', String(state.fragment.end));
      }
    }

    formData.append('lyricLines', JSON.stringify(lyricLines));
    formData.append('language', alignLangSelect.value);

    const res = await fetch('/api/align', { method: 'POST', body: formData, signal: abortController.signal });
    if (state.alignAbortController !== abortController) return;
    if (!res.ok) {
      throw new Error(await res.text());
    }
    const data = await res.json();
    if (state.alignAbortController !== abortController) return;
    const alignedResult = data.lineAlignments || [];

    const pct = Math.round((data.matchedRatio || 0) * 100);
    syncMatchBadge.textContent = `${pct}% match · ${data.language}`;

    if (data.fragmentSliced || alignFragmentDirectly) {
      // Strictly bound to [0 .. fragDur] relative to the selected fragment
      state.globalAlignments = null;
      if (!state.codeManuallyEdited) {
        const compiled = transformLyricsToCode(lyricsInput.value);
        state.compiledCode = compiled;
        codeEditor.value = compiled.codeText;
        state.lastCompiledLyricsText = lyricsInput.value;
      }
      state.manualFragmentLyrics = true;
      state.lineAlignments = alignedResult;
      alignStatusEl.textContent =
        data.method === 'whisper-forced-alignment'
          ? `Fragmento ${formatDurationMMSS(state.fragment.start)}→${formatDurationMMSS(state.fragment.end)} alineado (${data.language}) · ${data.matchedWordsCount}/${data.totalLyricWords} palabras`
          : `Fragmento ${formatDurationMMSS(state.fragment.start)}→${formatDurationMMSS(state.fragment.end)} sincronizado (${alignedResult.length} frases)`;
    } else if (state.fragment.active) {
      state.globalLyricsText = fullText;
      state.globalAlignments = alignedResult;
      const sliced = sliceAlignmentsForFragment(alignedResult, state.fragment.start, state.fragment.end);
      if (sliced.alignments.length > 0) {
        lyricsInput.value = sliced.lyricsText;
        const compiled = transformLyricsToCode(lyricsInput.value);
        state.compiledCode = compiled;
        codeEditor.value = compiled.codeText;
        state.lastCompiledLyricsText = sliced.lyricsText;
        state.codeManuallyEdited = false;
        state.lineAlignments = sliced.alignments;
        alignStatusEl.textContent =
          data.method === 'whisper-forced-alignment'
            ? `Alineado global (${data.language}) · fragmento ${formatDurationMMSS(state.fragment.start)}→${formatDurationMMSS(state.fragment.end)} (${sliced.alignments.length} frases)`
            : `Sincronizado (${sliced.alignments.length} frases en fragmento)`;
      } else {
        // Never wipe user's lyrics to empty if Whisper missed the sub-range — keep current lyrics compiled cleanly
        if (!state.compiledCode || lyricsInput.value !== state.lastCompiledLyricsText) {
          const compiled = transformLyricsToCode(lyricsInput.value);
          state.compiledCode = compiled;
          codeEditor.value = compiled.codeText;
          state.lastCompiledLyricsText = lyricsInput.value;
        }
        state.lineAlignments = null;
        alignStatusEl.textContent = 'Sin coincidencias exactas en el rango; usando tu letra en tiempo estimado.';
      }
    } else {
      state.globalLyricsText = fullText;
      state.globalAlignments = alignedResult;
      if (!state.codeManuallyEdited) {
        const compiled = transformLyricsToCode(lyricsInput.value);
        state.compiledCode = compiled;
        codeEditor.value = compiled.codeText;
        state.lastCompiledLyricsText = lyricsInput.value;
      }
      state.lineAlignments = alignedResult;
      alignStatusEl.textContent =
        data.method === 'whisper-forced-alignment'
          ? `Alineado (${data.language}) · ${data.matchedWordsCount}/${data.totalLyricWords} palabras exactas · pausas preservadas`
          : `Sincronizado por actividad vocal (${alignedResult.length} frases)`;
    }

    drawFragmentTimeline();
    rebuildTimeline();
  } catch (err) {
    if (err?.name === 'AbortError') return;
    alignStatusEl.textContent = `Error al alinear: ${err.message}`;
    syncMatchBadge.textContent = 'Error';
  } finally {
    if (state.alignAbortController === abortController) {
      state.alignAbortController = null;
      state.isAligning = false;
      btnAutoAlign.disabled = false;
    }
  }
}

function drawWaveform(analysis) {
  const ctx = waveformCanvas.getContext('2d');
  const W = waveformCanvas.width;
  const H = waveformCanvas.height;
  ctx.clearRect(0, 0, W, H);

  if (!analysis?.frames?.length) return;
  const frames = analysis.frames;

  // Draw beat markers
  ctx.fillStyle = 'rgba(110, 231, 255, 0.25)';
  for (const bt of analysis.beats) {
    const x = (bt / analysis.duration) * W;
    ctx.fillRect(x, 0, 1.5, H);
  }

  // Draw RMS bars
  ctx.fillStyle = state.palette.primary;
  const step = Math.max(1, Math.floor(frames.length / 180));
  const barW = W / Math.ceil(frames.length / step);
  for (let i = 0; i < frames.length; i += step) {
    const amp = Math.min(1, frames[i].rms);
    const barH = Math.max(2, amp * (H - 8));
    const x = (i / frames.length) * W;
    ctx.fillRect(x, (H - barH) / 2, Math.max(1, barW - 1), barH);
  }
}

async function loadAudioFromArrayBuffer(arrayBuffer, displayName, objectUrl, loadToken = state.audioLoadToken) {
  audioNameEl.textContent = displayName;
  audioStatsEl.textContent = 'Analizando frecuencias & beats...';
  audioEl.src = objectUrl;

  const analysis = await analyzeAudioArrayBuffer(arrayBuffer, 30);
  if (loadToken !== state.audioLoadToken) return false;
  state.rawAudioAnalysis = analysis;
  state.audioAnalysis = analysis;
  state.fragment = { start: 0, end: Number(analysis.duration.toFixed(2)), active: false };
  state.fragmentSelectionTouched = false;
  telemetryBeats.textContent = `BEATS: ${analysis.beats.length}`;
  audioStatsEl.textContent = `${analysis.duration.toFixed(1)}s · ${analysis.beats.length} beats detectados`;
  drawWaveform(analysis);
  rebuildTimeline();
  return true;
}

async function loadDemoContent() {
  const token = ++state.audioLoadToken;
  if (state.alignAbortController) {
    state.alignAbortController.abort();
    state.alignAbortController = null;
    state.isAligning = false;
    btnAutoAlign.disabled = false;
  }
  const [lyricsRes, audioRes] = await Promise.all([
    fetch('/demo/demo-lyrics.txt'),
    fetch('/demo/neon-syntax-demo.mp3')
  ]);
  if (token !== state.audioLoadToken) return;
  const lyricsText = await lyricsRes.text();
  if (token !== state.audioLoadToken) return;
  lyricsInput.value = lyricsText;
  state.demoLyricsText = lyricsText;
  state.lyricSourceMode = 'demo';
  state.globalLyricsText = lyricsText;
  state.lastCompiledLyricsText = lyricsText;
  state.manualFragmentLyrics = false;
  state.codeManuallyEdited = false;
  state.globalAlignments = null;
  state.lineAlignments = null;
  state.selectedTrack = null;
  state.lrclibDetail = null;
  if (fragmentPanel) fragmentPanel.classList.add('hidden');
  if (fragAvailableLabel) fragAvailableLabel.textContent = 'Disponible: 0:30';
  syncMatchBadge.textContent = '—';
  alignStatusEl.textContent = 'Sin alineación vocal ejecutada aún.';

  const audioBuf = await audioRes.arrayBuffer();
  if (token !== state.audioLoadToken) return;
  state.audioSourceMode = 'demo';
  state.previewUrl = null;
  state.uploadedFile = null;
  const ok = await loadAudioFromArrayBuffer(audioBuf, 'neon-syntax-demo.mp3', '/demo/neon-syntax-demo.mp3', token);
  if (!ok) return;
  transformLyricsNow();
}

function formatDurationMMSS(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatTimeInput(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const m = Math.floor(clamped / 60);
  const rem = clamped - m * 60;
  const whole = Math.floor(rem);
  const frac = Math.round((rem - whole) * 10);
  const secStr = String(whole).padStart(2, '0');
  return frac > 0 ? `${m}:${secStr}.${frac}` : `${m}:${secStr}`;
}

function parseTimeInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length === 2) {
      const m = parseFloat(parts[0]);
      const sec = parseFloat(parts[1]);
      if (!Number.isNaN(m) && !Number.isNaN(sec)) return Math.max(0, m * 60 + sec);
    }
  }
  const num = parseFloat(s);
  return Number.isNaN(num) ? NaN : Math.max(0, num);
}

function getFragmentSourceMaxDuration() {
  if (state.rawAudioAnalysis?.duration) return state.rawAudioAnalysis.duration;
  if (state.lrclibDetail?.duration) return state.lrclibDetail.duration;
  if (state.selectedTrack?.duration) return state.selectedTrack.duration;
  return 30;
}

function getFragmentSelection() {
  const totalDur = Math.max(1, getFragmentSourceMaxDuration());
  const rawStart = parseTimeInput(fragStartInput.value);
  const rawEnd = parseTimeInput(fragEndInput.value);
  let fStart = Number.isNaN(rawStart) ? 0 : Math.max(0, Math.min(totalDur - 0.5, rawStart));
  let fEnd = Number.isNaN(rawEnd) ? Math.min(totalDur, fStart + 30) : Math.min(totalDur, rawEnd);
  if (fEnd < fStart + 0.5) {
    fEnd = Math.min(totalDur, fStart + 0.5);
    fStart = Math.max(0, fEnd - 0.5);
  }
  return {
    totalDur,
    fStart: Number(fStart.toFixed(2)),
    fEnd: Number(fEnd.toFixed(2))
  };
}

function setFragmentInputs(fStart, fEnd) {
  const totalDur = Math.max(1, getFragmentSourceMaxDuration());
  const s = Math.max(0, Math.min(totalDur - 0.5, fStart));
  const e = Math.min(totalDur, Math.max(s + 0.5, fEnd));
  fragStartInput.value = formatTimeInput(s);
  fragEndInput.value = formatTimeInput(e);
  drawFragmentTimeline();
}

function getActiveSourceSyncLines() {
  if (state.lyricSourceMode === 'manual') {
    if (!state.manualFragmentLyrics && Array.isArray(state.globalAlignments) && state.globalAlignments.length > 0) {
      return state.globalAlignments;
    }
    const lrcLines = buildManualLrcAlignmentsIfPresent(state.globalLyricsText || lyricsInput.value);
    if (lrcLines) return lrcLines;
    return [];
  }
  if (state.audioSourceMode === 'preview' && Array.isArray(state.previewAlignedLines) && state.previewAlignedLines.length > 0) {
    return state.previewAlignedLines;
  }
  if (Array.isArray(state.globalAlignments) && state.globalAlignments.length > 0) {
    return state.globalAlignments;
  }
  return state.lrclibDetail?.lines || [];
}

function drawFragmentTimeline() {
  if (!fragTimelineCanvas) return;
  const ctx = fragTimelineCanvas.getContext('2d');
  const W = fragTimelineCanvas.width;
  const H = fragTimelineCanvas.height;
  ctx.clearRect(0, 0, W, H);

  const { totalDur, fStart, fEnd } = getFragmentSelection();
  const fragDur = Math.max(0.5, fEnd - fStart);
  fragDurationLabel.textContent = `${formatDurationMMSS(fragDur)} (${fragDur.toFixed(1)}s)`;
  if (fragAvailableLabel) {
    const modeTag =
      state.audioSourceMode === 'preview'
        ? 'Preview proveedor (máx 0:30)'
        : state.audioSourceMode === 'upload'
          ? 'Audio completo'
          : 'Audio demo';
    fragAvailableLabel.textContent = `Disponible: ${formatDurationMMSS(totalDur)} · ${modeTag}`;
  }

  // Time ruler ticks at top
  ctx.fillStyle = 'rgba(114, 146, 130, 0.5)';
  ctx.font = '9px monospace';
  const tickStep = totalDur > 120 ? 30 : totalDur > 45 ? 15 : 5;
  for (let t = 0; t <= totalDur; t += tickStep) {
    const tx = (t / totalDur) * W;
    ctx.fillRect(tx, 0, 1, 6);
    if (tx < W - 26) ctx.fillText(formatDurationMMSS(t), tx + 2, 13);
  }

  const frames = state.rawAudioAnalysis?.frames || [];
  if (frames.length > 0) {
    ctx.fillStyle = 'rgba(0, 255, 136, 0.24)';
    const step = Math.max(1, Math.floor(frames.length / 180));
    for (let i = 0; i < frames.length; i += step) {
      const x = (i / frames.length) * W;
      const h = Math.max(2, Math.min(1, frames[i].rms) * (H - 22));
      ctx.fillRect(x, (H - h) / 2 + 4, 2, h);
    }
  }

  const lines = getActiveSourceSyncLines();
  ctx.fillStyle = 'rgba(110, 231, 255, 0.78)';
  for (const ln of lines) {
    const lx = (ln.startTime / totalDur) * W;
    ctx.fillRect(lx, H - 8, 2, 7);
  }

  // Dim unselected outer regions
  const x0 = (fStart / totalDur) * W;
  const x1 = (fEnd / totalDur) * W;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.fillRect(0, 0, x0, H);
  ctx.fillRect(x1, 0, Math.max(0, W - x1), H);

  // Selected fragment window + draggable edge handles
  ctx.fillStyle = 'rgba(0, 255, 136, 0.16)';
  ctx.fillRect(x0, 0, Math.max(3, x1 - x0), H);
  ctx.strokeStyle = '#00ff88';
  ctx.lineWidth = 2;
  ctx.strokeRect(x0, 1, Math.max(3, x1 - x0), H - 2);

  // Edge handles
  ctx.fillStyle = '#00ff88';
  ctx.fillRect(Math.max(0, x0 - 2), 0, 4, H);
  ctx.fillRect(Math.min(W - 4, x1 - 2), 0, 4, H);

  // Live audio playhead marker
  if (audioEl.src && Number.isFinite(audioEl.currentTime)) {
    const px = Math.max(0, Math.min(W, (audioEl.currentTime / totalDur) * W));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px - 1, 0, 2, H);
  }
}

function showFragmentWarning(messages) {
  if (!messages || messages.length === 0) {
    fragmentWarningEl.classList.add('hidden');
    fragmentWarningEl.innerHTML = '';
    return;
  }
  fragmentWarningEl.innerHTML = messages.map((m) => `<div>• ${m}</div>`).join('');
  fragmentWarningEl.classList.remove('hidden');
}

async function runMusicSearch() {
  const track = searchTrackInput.value.trim();
  const artist = searchArtistInput.value.trim();
  if (!track) {
    searchStatusEl.textContent = 'Escribe al menos el nombre de la canción.';
    return;
  }
  btnSearchMusic.disabled = true;
  searchStatusEl.textContent = 'Buscando en LRCLIB y catálogo autorizado...';
  searchResultsEl.innerHTML = '';

  try {
    const qs = new URLSearchParams({ track, artist });
    const res = await fetch(`/api/music/search?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error en búsqueda');

    const list = data.results?.length ? data.results : data.catalogFallback || [];
    if (list.length === 0) {
      searchStatusEl.textContent = 'No se encontraron coincidencias. Prueba otro título o pega tu letra manualmente en la pestaña Código.';
      return;
    }

    searchStatusEl.textContent =
      data.results?.length > 0
        ? `${list.length} versiones encontradas (priorizadas por Word Sync / Synced LRC).`
        : 'Sin registro en LRCLIB; se muestran resultados del catálogo autorizado para alinear manualmente o con Whisper.';

    list.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'search-card';
      const syncTag = item.hasWordSync
        ? '<span class="sync-badge aligned">Word Sync</span>'
        : item.hasSyncedLyrics
          ? '<span class="sync-badge interpolated">LRC Sync</span>'
          : item.hasPlainLyrics
            ? '<span class="sync-badge manual">Solo Texto</span>'
            : item.instrumental
              ? '<span class="sync-badge">Instrumental</span>'
              : '<span class="sync-badge">Sin Letra</span>';

      const audioTag = item.previewUrl
        ? `<span class="sync-badge aligned">Audio ${item.previewSource === 'itunes' ? 'Apple' : 'Deezer'} 30s</span>`
        : '<span class="sync-badge">Sin Preview</span>';

      const durWarn = item.durationMismatch
        ? `<span class="sync-badge manual">⚠ Δ${item.durationDeltaSec}s</span>`
        : '';

      const thumbHtml = item.artworkUrl
        ? `<img class="search-thumb" src="${item.artworkUrl}" alt="cover" />`
        : `<div class="search-thumb"></div>`;

      card.innerHTML = `
        ${thumbHtml}
        <div class="search-info">
          <div class="search-title">${item.trackName}</div>
          <div class="search-sub">${item.artistName} · ${item.albumName} · ${formatDurationMMSS(item.duration)}</div>
          <div class="search-badges">${syncTag}${audioTag}${durWarn}</div>
        </div>
      `;
      card.addEventListener('click', () => {
        searchResultsEl.querySelectorAll('.search-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        selectSearchTrack(item);
      });
      searchResultsEl.appendChild(card);
    });
  } catch (err) {
    searchStatusEl.textContent = `Error al buscar: ${err.message}`;
  } finally {
    btnSearchMusic.disabled = false;
  }
}

async function loadCatalogPreviewAudio(item, detail, warnings) {
  const proxyUrl = `/api/music/preview-audio?url=${encodeURIComponent(item.previewUrl)}`;
  const audioRes = await fetch(proxyUrl);
  if (!audioRes.ok) throw new Error('Error descargando audio autorizado de preview');
  const buf = await audioRes.arrayBuffer();
  const objUrl = URL.createObjectURL(
    new Blob([buf], { type: item.previewSource === 'deezer' ? 'audio/mpeg' : 'audio/mp4' })
  );

  state.audioSourceMode = 'preview';
  state.previewUrl = item.previewUrl;
  state.uploadedFile = null;
  await loadAudioFromArrayBuffer(buf, `${item.trackName} (Preview 30s)`, objUrl);

  const audioDur = state.rawAudioAnalysis.duration;
  setFragmentInputs(0, audioDur);
  btnUseCatalogPreview.classList.add('hidden');

  if (detail?.duration && detail.duration > audioDur + 5) {
    warnings.push(
      `El proveedor (${item.previewSource === 'itunes' ? 'Apple Music' : 'Deezer'}) solo entrega una vista previa de ${formatDurationMMSS(audioDur)} (la canción completa dura ${formatDurationMMSS(detail.duration)}). El selector está limitado a ese intervalo de 30s; para seleccionar libremente cualquier parte (ej. 1:20–1:50), carga tu archivo de audio con "📁 Audio Completo".`
    );
    showFragmentWarning(warnings);
  }

  if (detail?.hasSyncedLyrics && detail.duration > audioDur + 8) {
    selAudioBadge.textContent = 'Alineando preview 30s...';
    const alignRes = await fetch('/api/music/align-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        previewUrl: item.previewUrl,
        lrclibLines: detail.lines,
        language: 'auto'
      })
    });
    if (alignRes.ok) {
      const pData = await alignRes.json();
      if (pData.matched && pData.lines?.length > 0) {
        state.previewAlignedLines = pData.lines;
        selAudioBadge.textContent = `Preview 30s sincronizado (${pData.lines.length} líneas)`;
        selAudioBadge.className = 'sync-badge aligned';
      } else {
        warnings.push(
          'No se reconocieron suficientes versos de LRCLIB dentro del preview de 30s (puede ser un fragmento instrumental). Puedes cargar tu audio completo o ajustar manualmente.'
        );
        selAudioBadge.textContent = 'Preview 30s sin match';
      }
    }
  }
}

async function selectSearchTrack(item) {
  stopPlayback();
  state.selectedTrack = item;
  state.lrclibDetail = null;
  state.previewAlignedLines = null;
  state.globalAlignments = null;
  state.lineAlignments = null;
  state.lineAlignments = null;
  state.manualFragmentLyrics = false;
  state.codeManuallyEdited = false;
  if (state.lyricSourceMode !== 'manual') {
    state.globalLyricsText = '';
  }

  fragmentPanel.classList.remove('hidden');
  selTitleEl.textContent = item.trackName;
  selArtistEl.textContent = item.artistName;
  selAlbumEl.textContent = `${item.albumName} · ${formatDurationMMSS(item.duration)}`;
  if (item.artworkUrl) {
    selArtworkImg.src = item.artworkUrl;
    selArtworkImg.style.visibility = 'visible';
  } else {
    selArtworkImg.removeAttribute('src');
    selArtworkImg.style.visibility = 'hidden';
  }

  selSyncBadge.textContent = 'Cargando LRCLIB...';
  selSyncBadge.className = 'sync-badge';

  const hasLocalFullAudio = state.audioSourceMode === 'upload' && Boolean(state.uploadedFile);
  selAudioBadge.textContent = hasLocalFullAudio
    ? `Audio completo (${formatDurationMMSS(state.rawAudioAnalysis?.duration || 0)})`
    : item.previewUrl
      ? `Preview ${item.previewSource} 30s`
      : 'Sin preview automático';
  selAudioBadge.className = `sync-badge ${hasLocalFullAudio || item.previewUrl ? 'aligned' : ''}`;

  const warnings = [];
  if (item.durationMismatch) {
    warnings.push(
      `Diferencia de duración entre LRCLIB (${formatDurationMMSS(item.duration)}) y catálogo (${formatDurationMMSS(item.catalogDuration)}). Si es otra versión, elige otra fila o ajusta en Sincronía.`
    );
  }

  try {
    if (item.lrclibId) {
      const lrcRes = await fetch(`/api/music/track/${item.lrclibId}`);
      if (lrcRes.ok) {
        state.lrclibDetail = await lrcRes.json();
      }
    }

    const detail = state.lrclibDetail;
    const lrcFullText =
      (detail?.lines?.length
        ? detail.lines.map((l) => l.text || l.sourceLyric || '').filter(Boolean).join('\n')
        : detail?.plainLyrics) || '';
    if (detail && detail.syncMode !== 'none' && lrcFullText.trim()) {
      state.lyricSourceMode = 'lrclib';
      state.globalLyricsText = lrcFullText;
    } else if (state.lyricSourceMode !== 'manual') {
      state.globalLyricsText = lrcFullText;
    }
    if (!detail || detail.syncMode === 'none') {
      selSyncBadge.textContent = detail?.instrumental ? 'Instrumental' : 'Sin letra';
      warnings.push('No se encontraron letras para esta versión. Puedes pegar tu letra manualmente en Código.');
    } else if (detail.syncMode === 'word') {
      selSyncBadge.textContent = 'Word Sync (LRCLIB)';
      selSyncBadge.className = 'sync-badge aligned';
    } else if (detail.syncMode === 'line') {
      selSyncBadge.textContent = 'Line Sync (LRC)';
      selSyncBadge.className = 'sync-badge interpolated';
    } else {
      selSyncBadge.textContent = 'Sin Timestamps';
      selSyncBadge.className = 'sync-badge manual';
      warnings.push('Esta canción solo tiene letra plana sin timestamps. Aplica el fragmento y usa Auto-Alinear con Whisper o ajuste manual.');
    }

    if (hasLocalFullAudio) {
      // Preserve the user's already-loaded full audio track so they can select ANY range [0..fullDuration]!
      const fullDur = state.rawAudioAnalysis?.duration || 30;
      const defaultEnd = Math.min(fullDur, 30);
      setFragmentInputs(0, defaultEnd);
      state.fragmentSelectionTouched = false;
      if (item.previewUrl) btnUseCatalogPreview.classList.remove('hidden');
      else btnUseCatalogPreview.classList.add('hidden');
    } else if (item.previewUrl) {
      await loadCatalogPreviewAudio(item, detail, warnings);
    } else {
      btnUseCatalogPreview.classList.add('hidden');
      warnings.push('Sin preview autorizado en catálogo; usa "📁 Audio Completo" para cargar un archivo MP3/WAV y generar el MP4.');
      const totalD = detail?.duration || item.duration || 30;
      setFragmentInputs(0, Math.min(30, totalD));
    }
  } catch (err) {
    warnings.push(err.message);
  }

  showFragmentWarning(warnings);
  drawFragmentTimeline();
}

function commitFragmentSelection({ switchTab = true, autoAlignIfNeeded = false } = {}) {
  stopPlayback();
  flushPendingManualLyrics();
  const { totalDur, fStart, fEnd } = getFragmentSelection();
  setFragmentInputs(fStart, fEnd);
  state.fragmentSelectionTouched = true;
  const fragDur = Number((fEnd - fStart).toFixed(2));
  const sameRangeAsActive =
    state.fragment.active &&
    Math.abs(state.fragment.start - fStart) < 0.05 &&
    Math.abs(state.fragment.end - fEnd) < 0.05;

  const sourceLines = getActiveSourceSyncLines();
  const warnings = [];
  let triggerManualFragmentAlign = false;

  if (state.audioSourceMode === 'preview' && (state.lrclibDetail?.duration || 0) > totalDur + 5) {
    warnings.push(
      `Usando preview de 30s del proveedor (${formatDurationMMSS(totalDur)} disponibles). Para otros momentos de la canción completa, carga tu audio con "📁 Audio Completo".`
    );
  }

  if (state.lyricSourceMode === 'manual') {
    if (sourceLines.length > 0) {
      const sliced = sliceAlignmentsForFragment(sourceLines, fStart, fEnd);
      if (sliced.alignments.length > 0) {
        lyricsInput.value = sliced.lyricsText;
        const compiled = transformLyricsToCode(lyricsInput.value);
        state.compiledCode = compiled;
        codeEditor.value = compiled.codeText;
        state.lastCompiledLyricsText = sliced.lyricsText;
        state.codeManuallyEdited = false;
        state.lineAlignments = sliced.alignments;
        syncMatchBadge.textContent = `Sincronizado (${sliced.alignments.length} frases)`;
        alignStatusEl.textContent = `Fragmento manual sincronizado (${sliced.alignments.length} frases · ${formatDurationMMSS(fStart)}→${formatDurationMMSS(fEnd)})`;
      } else {
        // Keep user's manual lyrics and align directly to [fStart, fEnd] when explicitly confirming fragment
        state.lineAlignments = null;
        if (!state.compiledCode) transformLyricsNow();
        if (autoAlignIfNeeded && lyricsInput.value.trim() && (state.audioSourceMode === 'upload' || state.audioSourceMode === 'preview')) {
          triggerManualFragmentAlign = true;
        } else {
          syncMatchBadge.textContent = 'Letra manual';
          alignStatusEl.textContent =
            'Letra manual conservada. Presiona ✔ Confirmar Fragmento o 🎯 Auto-Alinear para sincronizar con este rango.';
        }
      }
    } else {
      // Preserve user's manual lyrics untouched — NEVER overwrite with LRCLIB or demo lyrics!
      if (!sameRangeAsActive && state.manualFragmentLyrics) {
        state.lineAlignments = null;
      }
      if (!state.compiledCode) {
        const compiled = transformLyricsToCode(lyricsInput.value);
        state.compiledCode = compiled;
        codeEditor.value = compiled.codeText;
        state.lastCompiledLyricsText = lyricsInput.value;
      }
      if (state.lineAlignments?.length > 0 && sameRangeAsActive) {
        syncMatchBadge.textContent = `Fragmento (${state.lineAlignments.length} frases)`;
      } else if (autoAlignIfNeeded && lyricsInput.value.trim() && (state.audioSourceMode === 'upload' || state.audioSourceMode === 'preview')) {
        state.lineAlignments = null;
        triggerManualFragmentAlign = true;
      } else {
        syncMatchBadge.textContent = 'Letra manual';
        alignStatusEl.textContent =
          lyricsInput.value.trim()
            ? 'Letra manual conservada. Presiona 🎯 Auto-Alinear Letra con Audio para sincronizarla con este fragmento.'
            : 'Agrega tu letra en 2. Código y presiona 🎯 Auto-Alinear.';
      }
    }
  } else if (sourceLines.length > 0) {
    const sliced = sliceAlignmentsForFragment(sourceLines, fStart, fEnd);
    if (sliced.alignments.length > 0) {
      lyricsInput.value = sliced.lyricsText;
      const compiled = transformLyricsToCode(lyricsInput.value);
      state.compiledCode = compiled;
      codeEditor.value = compiled.codeText;
      state.lastCompiledLyricsText = sliced.lyricsText;
      state.codeManuallyEdited = false;
      state.lineAlignments = sliced.alignments;

      const hasWords = sliced.alignments.some((a) => a.words && a.words.length > 0);
      const isGlobalWhisper =
        state.audioSourceMode !== 'preview' &&
        Array.isArray(state.globalAlignments) &&
        state.globalAlignments.length > 0;
      syncMatchBadge.textContent = isGlobalWhisper
        ? `Whisper (${sliced.alignments.length} frases)`
        : hasWords
          ? 'Word Sync (LRCLIB)'
          : 'Line Sync (LRC)';
      alignStatusEl.textContent = isGlobalWhisper
        ? `Fragmento sincronizado (${sliced.alignments.length} frases · ${formatDurationMMSS(fStart)}→${formatDurationMMSS(fEnd)})`
        : hasWords
          ? `Sincronizado por palabra desde LRCLIB (${sliced.alignments.length} frases · ${formatDurationMMSS(fStart)}→${formatDurationMMSS(fEnd)})`
          : `Sincronizado por frase desde LRCLIB (${sliced.alignments.length} frases · ${formatDurationMMSS(fStart)}→${formatDurationMMSS(fEnd)})`;
    } else {
      warnings.push('El fragmento seleccionado no contiene palabras sincronizadas dentro de ese rango. Desplaza la ventana en la línea de tiempo o usa Auto-Alinear con Whisper.');
      lyricsInput.value = '';
      const compiled = transformLyricsToCode('');
      state.compiledCode = compiled;
      codeEditor.value = compiled.codeText;
      state.lastCompiledLyricsText = '';
      state.lineAlignments = [];
      syncMatchBadge.textContent = 'Sin palabras';
      alignStatusEl.textContent = 'Sin palabras sincronizadas dentro del fragmento seleccionado.';
    }
  } else if (state.lrclibDetail?.plainLyrics) {
    state.lyricSourceMode = 'lrclib';
    state.globalLyricsText = state.lrclibDetail.plainLyrics;
    lyricsInput.value = state.lrclibDetail.plainLyrics;
    state.lastCompiledLyricsText = lyricsInput.value;
    transformLyricsNow();
    state.lineAlignments = null;
    syncMatchBadge.textContent = 'Sin Timestamps';
    alignStatusEl.textContent = 'Letra sin timestamps en LRCLIB (no inventados). Usa Auto-Alinear con Whisper o edita manualmente.';
    warnings.push('Canción sin timestamps en LRCLIB: se cargó la letra plana sin inventar tiempos.');
  } else if (lyricsInput.value.trim()) {
    if (!state.globalLyricsText) state.globalLyricsText = lyricsInput.value;
    if (!state.compiledCode) transformLyricsNow();
  } else {
    warnings.push('No hay letras disponibles para este fragmento.');
  }

  if (state.rawAudioAnalysis) {
    state.audioAnalysis = sliceAudioAnalysis(state.rawAudioAnalysis, fStart, fEnd);
    telemetryBeats.textContent = `BEATS: ${state.audioAnalysis.beats.length}`;
    drawWaveform(state.audioAnalysis);
  }

  state.fragment = { start: fStart, end: fEnd, active: true };
  state.duration = fragDur;
  state.currentTime = 0;
  if (audioEl.src) {
    state.pendingSeekTarget = fStart;
    audioEl.currentTime = fStart;
  }
  showFragmentWarning(warnings);
  rebuildTimeline();
  drawFragmentTimeline();
  if (switchTab) switchDockTab('tab-lyrics');
  if (triggerManualFragmentAlign) {
    state.manualFragmentLyrics = true;
    runForcedAlignment({ forceFragmentDirect: true });
  }
}

// Playback loop locked strictly to audioEl.currentTime as master clock
function startPlayback() {
  flushPendingManualLyrics();
  activateTouchedFragmentIfNeeded();
  audioBridge.ensureConnected();
  if (state.currentTime >= state.duration - 0.05) {
    state.currentTime = 0;
  }
  const offset = state.fragment.active ? state.fragment.start : 0;
  const targetAudioTime = offset + state.currentTime;
  audioEl.playbackRate = parseFloat(playbackRateSelect.value) || 1.0;
  if (audioEl.src && Math.abs(audioEl.currentTime - targetAudioTime) > 0.015) {
    state.pendingSeekTarget = targetAudioTime;
    audioEl.currentTime = targetAudioTime;
  } else {
    state.pendingSeekTarget = null;
  }
  audioEl.play().catch(() => {});
  state.isPlaying = true;
  btnPlay.textContent = '⏸ Pause';

  const tick = () => {
    if (!state.isPlaying) return;
    if (
      audioEl.seeking ||
      (state.pendingSeekTarget !== null && Math.abs(audioEl.currentTime - state.pendingSeekTarget) > 0.25)
    ) {
      renderAtCurrentTime();
      state.rafId = requestAnimationFrame(tick);
      return;
    }
    state.pendingSeekTarget = null;
    state.currentTime = getMasterAudioTime();
    const rawEnd = state.fragment.active ? state.fragment.end : state.duration;
    if (state.currentTime >= state.duration || audioEl.currentTime >= rawEnd - 0.02 || audioEl.ended) {
      stopPlayback();
      state.currentTime = state.duration;
      renderAtCurrentTime();
      return;
    }
    renderAtCurrentTime();
    state.rafId = requestAnimationFrame(tick);
  };
  if (state.rafId) cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(tick);
}

function stopPlayback() {
  state.isPlaying = false;
  audioEl.pause();
  state.currentTime = getMasterAudioTime();
  state.pendingSeekTarget = null;
  btnPlay.textContent = '▶ Play Preview';
  if (btnPlayFragment) btnPlayFragment.textContent = '▶ Escuchar';
  if (state.rafId) cancelAnimationFrame(state.rafId);
}

audioEl.addEventListener('seeked', () => {
  state.pendingSeekTarget = null;
  state.currentTime = getMasterAudioTime();
  renderAtCurrentTime();
});

audioEl.addEventListener('ratechange', () => {
  if (state.isPlaying) renderAtCurrentTime();
});

audioEl.addEventListener('ended', () => {
  stopPlayback();
  state.currentTime = state.duration;
  renderAtCurrentTime();
});

playbackRateSelect.addEventListener('change', () => {
  audioEl.playbackRate = parseFloat(playbackRateSelect.value) || 1.0;
});

btnPlay.addEventListener('click', () => {
  if (state.isPlaying) stopPlayback();
  else startPlayback();
});

btnRestart.addEventListener('click', () => {
  stopPlayback();
  state.currentTime = 0;
  const targetAudioTime = state.fragment.active ? state.fragment.start : 0;
  if (audioEl.src && Math.abs(audioEl.currentTime - targetAudioTime) > 0.015) {
    state.pendingSeekTarget = targetAudioTime;
    audioEl.currentTime = targetAudioTime;
  }
  renderAtCurrentTime();
});

scrubSlider.addEventListener('input', () => {
  const targetT = parseFloat(scrubSlider.value);
  const offset = state.fragment.active ? state.fragment.start : 0;
  const targetAudioTime = offset + targetT;
  state.currentTime = targetT;
  if (audioEl.src) {
    state.pendingSeekTarget = targetAudioTime;
    audioEl.currentTime = targetAudioTime;
  }
  renderAtCurrentTime();
});

btnSearchMusic.addEventListener('click', runMusicSearch);
[searchTrackInput, searchArtistInput].forEach((el) => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runMusicSearch();
  });
});

[fragStartInput, fragEndInput].forEach((el) => {
  el.addEventListener('change', () => {
    const { fStart, fEnd } = getFragmentSelection();
    setFragmentInputs(fStart, fEnd);
    state.fragmentSelectionTouched = true;
    if (state.fragment.active) {
      commitFragmentSelection({ switchTab: false });
    }
  });
  el.addEventListener('input', () => {
    state.fragmentSelectionTouched = true;
    drawFragmentTimeline();
  });
});

// Interactive drag-and-drop fragment timeline selection (move window or resize edges)
if (fragTimelineCanvas) {
  let dragState = null;

  const clientXToTime = (clientX) => {
    const rect = fragTimelineCanvas.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return frac * Math.max(1, getFragmentSourceMaxDuration());
  };

  fragTimelineCanvas.addEventListener('pointerdown', (e) => {
    const { totalDur, fStart, fEnd } = getFragmentSelection();
    const rect = fragTimelineCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const x0 = (fStart / totalDur) * rect.width;
    const x1 = (fEnd / totalDur) * rect.width;
    const tAtClick = clientXToTime(e.clientX);

    let mode = 'move';
    if (Math.abs(px - x0) <= 10) mode = 'resize-start';
    else if (Math.abs(px - x1) <= 10) mode = 'resize-end';
    else if (px < x0 || px > x1) {
      // Jump window centered on click while keeping current fragment duration
      const span = Math.max(1, fEnd - fStart);
      const ns = Math.max(0, Math.min(totalDur - span, tAtClick - span / 2));
      setFragmentInputs(ns, ns + span);
      mode = 'move';
      dragState = { mode, anchorT: tAtClick, origStart: ns, origEnd: ns + span, totalDur };
    }

    if (!dragState) {
      dragState = { mode, anchorT: tAtClick, origStart: fStart, origEnd: fEnd, totalDur };
    }
    fragTimelineCanvas.classList.add('dragging');
    fragTimelineCanvas.setPointerCapture(e.pointerId);
  });

  fragTimelineCanvas.addEventListener('pointermove', (e) => {
    if (!dragState) return;
    const curT = clientXToTime(e.clientX);
    const dt = curT - dragState.anchorT;
    const { totalDur, origStart, origEnd, mode } = dragState;

    if (mode === 'move') {
      const span = origEnd - origStart;
      const ns = Math.max(0, Math.min(totalDur - span, origStart + dt));
      setFragmentInputs(ns, ns + span);
    } else if (mode === 'resize-start') {
      const ns = Math.max(0, Math.min(origEnd - 0.5, origStart + dt));
      setFragmentInputs(ns, origEnd);
    } else if (mode === 'resize-end') {
      const ne = Math.min(totalDur, Math.max(origStart + 0.5, origEnd + dt));
      setFragmentInputs(origStart, ne);
    }
  });

  const endDrag = (e) => {
    if (!dragState) return;
    dragState = null;
    fragTimelineCanvas.classList.remove('dragging');
    if (fragTimelineCanvas.hasPointerCapture(e.pointerId)) {
      fragTimelineCanvas.releasePointerCapture(e.pointerId);
    }
    state.fragmentSelectionTouched = true;
    if (state.fragment.active) {
      commitFragmentSelection({ switchTab: false });
    }
  };
  fragTimelineCanvas.addEventListener('pointerup', endDrag);
  fragTimelineCanvas.addEventListener('pointercancel', endDrag);
}

btnPlayFragment.addEventListener('click', () => {
  if (!audioEl.src) return;
  if (state.isPlaying) {
    stopPlayback();
    return;
  }
  commitFragmentSelection({ switchTab: false });
  btnPlayFragment.textContent = '⏹ Detener';
  startPlayback();
});

btnApplyFragment.addEventListener('click', () => {
  commitFragmentSelection({ switchTab: true, autoAlignIfNeeded: true });
});

btnPickLocalAudio.addEventListener('click', () => audioFileInput.click());

btnUseCatalogPreview.addEventListener('click', async () => {
  if (!state.selectedTrack?.previewUrl) return;
  stopPlayback();
  const warnings = [];
  await loadCatalogPreviewAudio(state.selectedTrack, state.lrclibDetail, warnings);
  showFragmentWarning(warnings);
  drawFragmentTimeline();
});

lyricsInput.addEventListener('input', () => {
  state.lyricSourceMode = 'manual';
  state.globalLyricsText = lyricsInput.value;
  if (state.fragment.active) state.manualFragmentLyrics = true;
  if (lyricsInputTimer) clearTimeout(lyricsInputTimer);
  lyricsInputTimer = setTimeout(() => {
    transformLyricsNow();
  }, 150);
});

lyricsInput.addEventListener('change', () => {
  state.lyricSourceMode = 'manual';
  flushPendingManualLyrics();
});

btnTransform.addEventListener('click', () => {
  if (lyricsInput.value.trim() !== (state.demoLyricsText || '').trim()) {
    state.lyricSourceMode = 'manual';
  }
  transformLyricsNow();
});
btnLoadDemo.addEventListener('click', loadDemoContent);
btnAutoAlign.addEventListener('click', () => runForcedAlignment());
btnResetAlign.addEventListener('click', () => {
  state.lineAlignments = null;
  if (!state.fragment.active || state.manualFragmentLyrics) state.globalAlignments = null;
  alignStatusEl.textContent = 'Tiempos restaurados a estimación automática.';
  syncMatchBadge.textContent = 'Estimado';
  rebuildTimeline();
});

codeEditor.addEventListener('input', () => {
  state.codeManuallyEdited = true;
  state.lyricSourceMode = 'manual';
  state.compiledCode = tokenizeEditedCode(codeEditor.value, state.compiledCode);
  rebuildTimeline();
});

audioFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const token = ++state.audioLoadToken;
  stopPlayback();
  state.audioSourceMode = 'upload';
  state.previewUrl = null;
  state.uploadedFile = file;
  state.previewAlignedLines = null;
  state.globalAlignments = null;
  state.lineAlignments = null;
  state.fragmentSelectionTouched = false;
  const buf = await file.arrayBuffer();
  if (token !== state.audioLoadToken) return;
  const url = URL.createObjectURL(file);
  const ok = await loadAudioFromArrayBuffer(buf, file.name, url, token);
  if (!ok) return;

  if (state.selectedTrack) {
    const dur = state.rawAudioAnalysis.duration;
    selAudioBadge.textContent = `Audio completo (${formatDurationMMSS(dur)})`;
    selAudioBadge.className = 'sync-badge aligned';
    setFragmentInputs(0, Math.min(30, dur));
    state.fragmentSelectionTouched = false;
    if (state.selectedTrack.previewUrl) btnUseCatalogPreview.classList.remove('hidden');
    showFragmentWarning([
      `✓ Audio completo cargado (${formatDurationMMSS(dur)}). Arrastra o escribe cualquier rango (ej. 1:20 → 1:50) para sincronizarlo con LRCLIB.`
    ]);
    drawFragmentTimeline();
    return;
  }

  // Also show fragment selector even when audio is loaded manually without LRCLIB search
  const dur = state.rawAudioAnalysis.duration;
  fragmentPanel.classList.remove('hidden');
  selTitleEl.textContent = file.name;
  selArtistEl.textContent = 'Archivo de audio local';
  selAlbumEl.textContent = `Duración total: ${formatDurationMMSS(dur)}`;
  selArtworkImg.removeAttribute('src');
  selArtworkImg.style.visibility = 'hidden';
  selSyncBadge.textContent = lyricsInput.value.trim() ? 'Letra manual' : 'Sin letra';
  selAudioBadge.textContent = `Audio completo (${formatDurationMMSS(dur)})`;
  selAudioBadge.className = 'sync-badge aligned';
  btnUseCatalogPreview.classList.add('hidden');
  setFragmentInputs(0, Math.min(30, dur));
  state.fragmentSelectionTouched = false;
  showFragmentWarning([]);
  drawFragmentTimeline();

  state.lineAlignments = null;
  state.globalAlignments = null;
  const hasCustomManualLyrics =
    lyricsInput.value.trim().length > 0 &&
    (state.lyricSourceMode === 'manual' || lyricsInput.value.trim() !== (state.demoLyricsText || '').trim());
  if (hasCustomManualLyrics) {
    state.lyricSourceMode = 'manual';
    flushPendingManualLyrics();
    state.globalLyricsText = lyricsInput.value;
    alignStatusEl.textContent =
      'Audio cargado. Selecciona el fragmento arriba y presiona 🎯 Auto-Alinear (o ✔ Confirmar Fragmento) para sincronizarlo solo con ese fragmento.';
    syncMatchBadge.textContent = 'Pendiente';
    rebuildTimeline();
  } else {
    alignStatusEl.textContent =
      'Audio cargado. Pega tu letra en 2. Código (o búscala en 1. Buscar) y presiona 🎯 Auto-Alinear.';
    syncMatchBadge.textContent = 'Pendiente';
    rebuildTimeline();
  }
});

// Palette Presets & Color Pickers
function syncColorPickers() {
  document.getElementById('col-primary').value = state.palette.primary;
  document.getElementById('col-secondary').value = state.palette.secondary;
  document.getElementById('col-tertiary').value = state.palette.tertiary;
  document.getElementById('col-text').value = state.palette.text;
  document.getElementById('col-grid').value = state.palette.grid;
}

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const preset = COLOR_PRESETS[btn.dataset.preset];
    if (preset) {
      state.palette = { ...preset };
      syncColorPickers();
      engine.setPalette(state.palette);
      drawWaveform(state.audioAnalysis);
      renderAtCurrentTime();
    }
  });
});

[
  ['col-primary', 'primary'],
  ['col-secondary', 'secondary'],
  ['col-tertiary', 'tertiary'],
  ['col-text', 'text'],
  ['col-grid', 'grid']
].forEach(([id, key]) => {
  document.getElementById(id).addEventListener('input', (e) => {
    state.palette[key] = e.target.value;
    engine.setPalette(state.palette);
    renderAtCurrentTime();
  });
});

// Sliders
document.getElementById('cfg-speed').addEventListener('input', (e) => {
  state.typingSpeed = parseFloat(e.target.value);
  document.getElementById('val-speed').textContent = `${state.typingSpeed.toFixed(2)}×`;
  rebuildTimeline();
});

document.getElementById('cfg-duration').addEventListener('change', (e) => {
  state.durationOverride = Math.max(0, parseFloat(e.target.value) || 0);
  rebuildTimeline();
});

document.getElementById('cfg-bloom').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  state.sceneConfig.bloomStrength = v;
  document.getElementById('val-bloom').textContent = v.toFixed(2);
  engine.setConfig(state.sceneConfig);
  renderAtCurrentTime();
});

document.getElementById('cfg-crt').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  state.sceneConfig.crtIntensity = v;
  document.getElementById('val-crt').textContent = v.toFixed(2);
  engine.setConfig(state.sceneConfig);
  renderAtCurrentTime();
});

document.getElementById('cfg-dof').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  state.sceneConfig.dofAmount = v;
  document.getElementById('val-dof').textContent = v.toFixed(2);
  engine.setConfig(state.sceneConfig);
  renderAtCurrentTime();
});

document.getElementById('cfg-cam').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  state.sceneConfig.cameraIntensity = v;
  document.getElementById('val-cam').textContent = `${v.toFixed(2)}×`;
  engine.setConfig(state.sceneConfig);
  renderAtCurrentTime();
});

// Animation Style Selector (synced across Style tab, Export tab & SceneEngine)
const cfgAnimSelect = document.getElementById('cfg-animation-style');
const exportAnimSelect = document.getElementById('export-animation-style');
const animStyleCardsEl = document.getElementById('animation-style-cards');

function setAnimationStyle(styleId) {
  const resolved = ANIMATION_STYLES[styleId] ? styleId : DEFAULT_ANIMATION_STYLE;
  state.sceneConfig.animationStyle = resolved;
  if (cfgAnimSelect) cfgAnimSelect.value = resolved;
  if (exportAnimSelect) exportAnimSelect.value = resolved;
  if (animStyleCardsEl) {
    animStyleCardsEl.querySelectorAll('.anim-style-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.styleId === resolved);
    });
  }
  engine.setConfig(state.sceneConfig);
  renderAtCurrentTime();
}

function initAnimationStyleControls() {
  const styles = Object.values(ANIMATION_STYLES);
  if (cfgAnimSelect) {
    cfgAnimSelect.innerHTML = styles
      .map((st) => `<option value="${st.id}">${st.label}</option>`)
      .join('');
    cfgAnimSelect.addEventListener('change', (e) => setAnimationStyle(e.target.value));
  }
  if (exportAnimSelect) {
    exportAnimSelect.innerHTML = styles
      .map((st) => `<option value="${st.id}">${st.label}</option>`)
      .join('');
    exportAnimSelect.addEventListener('change', (e) => setAnimationStyle(e.target.value));
  }
  if (animStyleCardsEl) {
    animStyleCardsEl.innerHTML = '';
    for (const st of styles) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'anim-style-card';
      btn.dataset.styleId = st.id;
      btn.innerHTML = `<span class="anim-style-title">${st.label}</span><span class="anim-style-desc">${st.description}</span>`;
      btn.addEventListener('click', () => setAnimationStyle(st.id));
      animStyleCardsEl.appendChild(btn);
    }
  }
  setAnimationStyle(state.sceneConfig.animationStyle);
}
initAnimationStyleControls();

// Export Quality / Resolution / FPS Presets
const EXPORT_QUALITY_PRESETS = {
  hd_30: {
    id: 'hd_30',
    width: 1080,
    height: 1920,
    fps: 30,
    crf: 13,
    x264Preset: 'slow',
    audioBitrate: '320k'
  },
  hd_60: {
    id: 'hd_60',
    width: 1080,
    height: 1920,
    fps: 60,
    crf: 12,
    x264Preset: 'slow',
    audioBitrate: '320k'
  },
  qhd_60: {
    id: 'qhd_60',
    width: 1440,
    height: 2560,
    fps: 60,
    crf: 12,
    x264Preset: 'slow',
    audioBitrate: '320k'
  },
  uhd_60: {
    id: 'uhd_60',
    width: 2160,
    height: 3840,
    fps: 60,
    crf: 12,
    x264Preset: 'medium',
    audioBitrate: '320k'
  }
};

const exportQualitySelect = document.getElementById('export-quality');
const specResolutionEl = document.getElementById('spec-resolution');
const specFpsEl = document.getElementById('spec-fps');
const specCodecEl = document.getElementById('spec-codec');
state.exportQuality = 'hd_60';

function getSelectedExportPreset() {
  return EXPORT_QUALITY_PRESETS[state.exportQuality] || EXPORT_QUALITY_PRESETS.hd_60;
}

function updateExportSpecSummary() {
  const q = getSelectedExportPreset();
  if (specResolutionEl) specResolutionEl.textContent = `${q.width} × ${q.height} px (9:16 Vertical)`;
  if (specFpsEl) specFpsEl.textContent = `${q.fps} FPS determinístico`;
  if (specCodecEl) specCodecEl.textContent = `MP4 / H.264 High (CRF ${q.crf}) · AAC ${q.audioBitrate}`;
}

if (exportQualitySelect) {
  exportQualitySelect.value = state.exportQuality;
  exportQualitySelect.addEventListener('change', (e) => {
    const val = e.target.value;
    state.exportQuality = EXPORT_QUALITY_PRESETS[val] ? val : 'hd_60';
    updateExportSpecSummary();
  });
}
updateExportSpecSummary();

// MP4 Export Pipeline
btnRenderMp4.addEventListener('click', async () => {
  stopPlayback();
  flushPendingManualLyrics();
  activateTouchedFragmentIfNeeded();
  btnRenderMp4.disabled = true;
  renderProgressWrap.classList.remove('hidden');
  exportResultBox.classList.add('hidden');
  renderProgressFill.style.width = '4%';
  renderStatusText.textContent = 'Subiendo configuración & audio...';

  try {
    const formData = new FormData();
    if (state.audioSourceMode === 'upload' && state.uploadedFile) {
      formData.append('audio', state.uploadedFile);
    } else if (state.audioSourceMode === 'preview' && state.previewUrl) {
      formData.append('previewUrl', state.previewUrl);
    } else {
      formData.append('useDemoAudio', 'true');
    }

    if (state.fragment.active && state.fragment.end > state.fragment.start + 0.4) {
      formData.append('fragmentStart', String(state.fragment.start));
      formData.append('fragmentEnd', String(state.fragment.end));
    }

    const q = getSelectedExportPreset();
    const payload = {
      width: q.width,
      height: q.height,
      fps: q.fps,
      crf: q.crf,
      x264Preset: q.x264Preset,
      audioBitrate: q.audioBitrate,
      timeline: state.timeline,
      audioAnalysis: state.audioAnalysis,
      palette: state.palette,
      config: state.sceneConfig
    };
    formData.append('payload', JSON.stringify(payload));

    const startRes = await fetch('/api/render', { method: 'POST', body: formData });
    if (!startRes.ok) {
      throw new Error(await startRes.text());
    }
    const { jobId } = await startRes.json();

    // Listen to SSE progress
    await new Promise((resolve, reject) => {
      const ev = new EventSource(`/api/render/${jobId}/events`);
      ev.onmessage = (msg) => {
        const data = JSON.parse(msg.data);
        if (data.status === 'rendering') {
          const pct = Math.max(5, Math.min(98, Math.round((data.frame / Math.max(1, data.totalFrames)) * 100)));
          renderProgressFill.style.width = `${pct}%`;
          renderStatusText.textContent = `Renderizando frame ${data.frame} / ${data.totalFrames} (${pct}%)`;
        } else if (data.status === 'encoding') {
          renderProgressFill.style.width = '99%';
          renderStatusText.textContent = `Codificando H.264 High ${q.width}×${q.height} @ ${q.fps}FPS...`;
        } else if (data.status === 'done') {
          ev.close();
          const outW = data.width || q.width;
          const outH = data.height || q.height;
          const outFps = data.fps || q.fps;
          renderProgressFill.style.width = '100%';
          renderStatusText.textContent = `¡Listo! MP4 ${outW}×${outH} · ${outFps}FPS generado (${data.elapsedSec}s)`;
          exportedVideo.src = data.videoUrl;
          downloadMp4Link.href = data.videoUrl;
          downloadMp4Link.download = `lyrics-as-code-${outW}x${outH}-${outFps}fps.mp4`;
          exportResultBox.classList.remove('hidden');
          resolve();
        } else if (data.status === 'error') {
          ev.close();
          reject(new Error(data.error || 'Error en renderizado'));
        }
      };
      ev.onerror = () => {
        ev.close();
        reject(new Error('Conexión SSE interrumpida'));
      };
    });
  } catch (err) {
    renderStatusText.textContent = `Error: ${err.message}`;
  } finally {
    btnRenderMp4.disabled = false;
  }
});

// Boot with demo project
loadDemoContent().catch((err) => {
  console.error('Failed to load demo content:', err);
});
