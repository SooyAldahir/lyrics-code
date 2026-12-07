/**
 * Web Audio API Analyzer & Deterministic Feature Extractor
 * Extracts beat onsets, bass/mid/high energy bands, and RMS curves
 * at 30fps so real-time preview and offline MP4 rendering stay 100% synchronized.
 */

export async function analyzeAudioArrayBuffer(arrayBuffer, targetFps = 30) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  let audioBuffer;
  try {
    // Copy buffer because decodeAudioData detaches it in some browsers
    const copy = arrayBuffer.slice(0);
    audioBuffer = await ctx.decodeAudioData(copy);
  } finally {
    await ctx.close().catch(() => {});
  }

  const sampleRate = audioBuffer.sampleRate;
  const duration = audioBuffer.duration;
  const length = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;

  // Mix down to mono Float32Array
  const mono = new Float32Array(length);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }

  const totalFrames = Math.max(1, Math.ceil(duration * targetFps));
  const samplesPerFrame = Math.max(1, Math.floor(sampleRate / targetFps));

  // Simple 1-pole IIR filters to separate Bass (<180Hz), Mid (180-2200Hz), High (>2200Hz)
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  const hpAlpha = 1 - Math.exp((-2 * Math.PI * 2200) / sampleRate);

  const bassArr = new Float32Array(totalFrames);
  const midArr = new Float32Array(totalFrames);
  const highArr = new Float32Array(totalFrames);
  const rmsArr = new Float32Array(totalFrames);

  let lpState = 0;
  let hpLpState = 0;

  for (let f = 0; f < totalFrames; f++) {
    const start = Math.floor((f / targetFps) * sampleRate);
    const end = Math.min(length, start + samplesPerFrame);
    const count = Math.max(1, end - start);

    let sumSq = 0;
    let bassSq = 0;
    let midSq = 0;
    let highSq = 0;

    for (let i = start; i < end; i++) {
      const x = mono[i];
      lpState += lpAlpha * (x - lpState);
      hpLpState += hpAlpha * (x - hpLpState);

      const bass = lpState;
      const high = x - hpLpState;
      const mid = hpLpState - lpState;

      sumSq += x * x;
      bassSq += bass * bass;
      midSq += mid * mid;
      highSq += high * high;
    }

    rmsArr[f] = Math.sqrt(sumSq / count);
    bassArr[f] = Math.sqrt(bassSq / count);
    midArr[f] = Math.sqrt(midSq / count);
    highArr[f] = Math.sqrt(highSq / count);
  }

  // Normalize each band robustly using 95th percentile peak
  const normalize = (arr) => {
    const sorted = Array.from(arr).sort((a, b) => a - b);
    const p96 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.96))] || 0.001;
    const scale = 1 / Math.max(0.0005, p96);
    const out = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      out[i] = Math.min(1.25, arr[i] * scale);
    }
    return out;
  };

  const rms = normalize(rmsArr);
  const bass = normalize(bassArr);
  const mid = normalize(midArr);
  const high = normalize(highArr);

  // Beat / onset detection via bass + mid positive flux above local moving average
  const beats = [];
  const onset = new Array(totalFrames).fill(0);
  const win = Math.max(4, Math.round(targetFps * 0.45));
  let lastBeatTime = -1;

  for (let f = 1; f < totalFrames; f++) {
    const flux = Math.max(0, bass[f] - bass[f - 1]) * 0.7 + Math.max(0, mid[f] - mid[f - 1]) * 0.3;
    let localAvg = 0;
    const wStart = Math.max(0, f - win);
    const wEnd = Math.min(totalFrames - 1, f + Math.floor(win / 2));
    for (let k = wStart; k <= wEnd; k++) {
      localAvg += bass[k] * 0.7 + mid[k] * 0.3;
    }
    localAvg /= Math.max(1, wEnd - wStart + 1);

    const t = f / targetFps;
    const combined = bass[f] * 0.7 + mid[f] * 0.3;
    const isPeak =
      flux > 0.09 &&
      combined > localAvg * 1.16 &&
      combined > 0.28 &&
      t - lastBeatTime >= 0.28;

    if (isPeak) {
      beats.push(Number(t.toFixed(3)));
      onset[f] = Math.min(1, flux * 3.5);
      lastBeatTime = t;
    }
  }

  // Smooth onset decay so visuals pulse naturally after a beat
  const pulse = new Array(totalFrames).fill(0);
  let p = 0;
  for (let f = 0; f < totalFrames; f++) {
    p = Math.max(onset[f], p * 0.82);
    pulse[f] = Number(p.toFixed(3));
  }

  // Detect high-energy chorus / peak segments
  const smoothEnergy = new Array(totalFrames).fill(0);
  const eWin = Math.round(targetFps * 1.5);
  for (let f = 0; f < totalFrames; f++) {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, f - eWin); k <= Math.min(totalFrames - 1, f + eWin); k++) {
      s += rms[k];
      c++;
    }
    smoothEnergy[f] = Number((s / Math.max(1, c)).toFixed(3));
  }

  const frames = new Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    frames[f] = {
      rms: Number(rms[f].toFixed(3)),
      bass: Number(bass[f].toFixed(3)),
      mid: Number(mid[f].toFixed(3)),
      high: Number(high[f].toFixed(3)),
      pulse: pulse[f],
      energy: smoothEnergy[f]
    };
  }

  const result = {
    duration,
    sampleRate,
    fps: targetFps,
    totalFrames,
    beats,
    frames
  };
  Object.defineProperty(result, '_pcm', {
    value: { mono, sampleRate, duration },
    enumerable: false,
    configurable: true
  });
  return result;
}

/**
 * Slice exact PCM samples [fragStart, fragEnd] into a 16kHz mono 16-bit WAV Blob.
 * Guarantees /api/align only receives and synchronizes with the selected audio fragment.
 */
export function sliceAnalysisPcmToWavBlob(analysis, fragStart, fragEnd, targetSampleRate = 16000) {
  const pcm = analysis?._pcm;
  if (!pcm || !pcm.mono || !pcm.sampleRate) return null;

  const srcRate = pcm.sampleRate;
  const mono = pcm.mono;
  const safeStart = Math.max(0, Number(fragStart) || 0);
  const safeEnd = Math.min(pcm.duration, Math.max(safeStart + 0.5, Number(fragEnd) || pcm.duration));
  const dur = Math.max(0.5, safeEnd - safeStart);

  const srcStartIdx = Math.max(0, Math.floor(safeStart * srcRate));
  const srcEndIdx = Math.min(mono.length, Math.ceil(safeEnd * srcRate));
  const srcCount = srcEndIdx - srcStartIdx;
  if (srcCount < 100) return null;

  const outLength = Math.max(1, Math.round(dur * targetSampleRate));
  const byteLength = 44 + outLength * 2;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + outLength * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, 1, true);  // Mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);  // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, outLength * 2, true);

  const ratio = srcRate / targetSampleRate;
  for (let i = 0; i < outLength; i++) {
    const pos = srcStartIdx + i * ratio;
    const i0 = Math.min(srcEndIdx - 1, Math.floor(pos));
    const i1 = Math.min(srcEndIdx - 1, i0 + 1);
    const frac = pos - i0;
    const sample = mono[i0] + (mono[i1] - mono[i0]) * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  return new Blob([buf], { type: 'audio/wav' });
}

/**
 * Slice precomputed audioAnalysis to a fragment [fragStart, fragEnd] shifted to t=0.
 */
export function sliceAudioAnalysis(analysis, fragStart, fragEnd) {
  if (!analysis || !Array.isArray(analysis.frames)) return null;
  const fps = analysis.fps || 30;
  const start = Math.max(0, fragStart);
  const end = Math.min(analysis.duration, Math.max(start + 0.5, fragEnd));
  const f0 = Math.max(0, Math.floor(start * fps));
  const f1 = Math.min(analysis.frames.length, Math.ceil(end * fps));
  const frames = analysis.frames.slice(f0, f1);
  const beats = (analysis.beats || [])
    .filter((b) => b >= start && b <= end)
    .map((b) => Number((b - start).toFixed(3)));

  return {
    ...analysis,
    duration: Number((end - start).toFixed(3)),
    totalFrames: frames.length,
    beats,
    frames
  };
}

/**
 * Sample precomputed audio analysis at arbitrary time t (seconds) with linear interpolation.
 */
export function sampleAudioAtTime(analysis, t) {
  if (!analysis || !analysis.frames || analysis.frames.length === 0) {
    // Gentle idle fallback curve if no audio loaded yet
    const wave = 0.25 + 0.15 * Math.sin(t * 2.2);
    return { rms: wave, bass: wave, mid: wave * 0.8, high: wave * 0.5, pulse: 0, energy: 0.3 };
  }

  const exactIdx = Math.max(0, Math.min(analysis.frames.length - 1, t * analysis.fps));
  const i0 = Math.floor(exactIdx);
  const i1 = Math.min(analysis.frames.length - 1, i0 + 1);
  const frac = exactIdx - i0;

  const a = analysis.frames[i0];
  const b = analysis.frames[i1];
  const lerp = (x, y) => x + (y - x) * frac;

  return {
    rms: lerp(a.rms, b.rms),
    bass: lerp(a.bass, b.bass),
    mid: lerp(a.mid, b.mid),
    high: lerp(a.high, b.high),
    pulse: Math.max(a.pulse, b.pulse * (1 - frac * 0.4)),
    energy: lerp(a.energy, b.energy)
  };
}

/**
 * Live Web Audio API Analyser bridge for interactive preview playback.
 */
export class LiveAudioBridge {
  constructor(audioElement) {
    this.audioEl = audioElement;
    this.ctx = null;
    this.analyser = null;
    this.source = null;
    this.freqData = null;
  }

  ensureConnected() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.72;
    this.source = this.ctx.createMediaElementSource(this.audioEl);
    this.source.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
  }

  getLiveBands() {
    if (!this.analyser || !this.freqData) return null;
    this.analyser.getByteFrequencyData(this.freqData);
    const len = this.freqData.length;
    const avgRange = (s, e) => {
      let sum = 0;
      const hi = Math.min(len, e);
      for (let i = s; i < hi; i++) sum += this.freqData[i];
      return sum / (Math.max(1, hi - s) * 255);
    };
    const bass = avgRange(0, 6);
    const mid = avgRange(6, 36);
    const high = avgRange(36, 128);
    const rms = bass * 0.45 + mid * 0.4 + high * 0.15;
    return { bass, mid, high, rms };
  }
}
