import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { alignLyricsWithAudio } from '../aligner.js';
import { createApp } from '../server.js';
import { renderVideoToMp4 } from '../renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP_DIR = path.join(ROOT, 'uploads', 'sync-test');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(TMP_DIR, { recursive: true });

function runCmd(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf-8' });
  if (r.status !== 0) {
    throw new Error(`${cmd} failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return r;
}

/**
 * Build a multi-segment song with exact known vocal onset times + soft synth backing.
 */
function synthesizeVocalSong({ outMp3, voice, segments, totalDuration }) {
  const partFiles = [];
  segments.forEach((seg, idx) => {
    const aiff = path.join(TMP_DIR, `seg_${path.basename(outMp3, '.mp3')}_${idx}.aiff`);
    const wav = path.join(TMP_DIR, `seg_${path.basename(outMp3, '.mp3')}_${idx}.wav`);
    runCmd('say', ['-v', voice, '-r', String(seg.rate || 165), seg.text, '-o', aiff]);
    runCmd('ffmpeg', ['-y', '-i', aiff, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', wav]);
    partFiles.push({ wav, startMs: Math.round(seg.start * 1000) });
  });

  // Generate soft ambient chord pad backing at low volume (-22 dB) so Whisper still hears singing clearly like a real mix
  const backingWav = path.join(TMP_DIR, `backing_${path.basename(outMp3, '.mp3')}.wav`);
  runCmd('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', `sine=frequency=110:duration=${totalDuration}`,
    '-f', 'lavfi',
    '-i', `sine=frequency=220:duration=${totalDuration}`,
    '-filter_complex', '[0:a][1:a]amix=inputs=2:weights=0.6 0.4,volume=0.055,afade=t=in:d=0.5,afade=t=out:st=' + (totalDuration - 0.8) + ':d=0.8',
    '-ar', '44100', '-ac', '2', backingWav
  ]);

  const inputs = ['-i', backingWav];
  const filterParts = ['[0:a]volume=1.0[bg]'];
  const mixLabels = ['[bg]'];

  partFiles.forEach((p, idx) => {
    inputs.push('-i', p.wav);
    const lbl = `v${idx}`;
    filterParts.push(`[${idx + 1}:a]adelay=${p.startMs}|${p.startMs},volume=1.15[${lbl}]`);
    mixLabels.push(`[${lbl}]`);
  });

  const filterComplex =
    filterParts.join(';') +
    `;${mixLabels.join('')}amix=inputs=${mixLabels.length}:normalize=0:duration=first`;

  runCmd('ffmpeg', [
    '-y',
    ...inputs,
    '-filter_complex', filterComplex,
    '-c:a', 'libmp3lame',
    '-b:a', '192k',
    '-t', String(totalDuration),
    outMp3
  ]);
}

async function runTests() {
  console.log('1) Synthesizing Spanish test song (3.5s intro + 3.0s mid instrumental break)...');
  const esMp3 = path.join(TMP_DIR, 'test_spanish_song.mp3');
  const esSegments = [
    { start: 3.5, rate: 160, text: 'En la noche digital' },
    { start: 6.2, rate: 160, text: 'Si el silencio cae hoy' },
    // 8.8s .. 11.8s instrumental break
    { start: 11.8, rate: 175, text: 'Corre por el cable de neon' },
    { start: 15.2, rate: 155, text: 'Nunca dejes de brillar' }
  ];
  synthesizeVocalSong({ outMp3: esMp3, voice: 'Paulina', segments: esSegments, totalDuration: 19.0 });

  const esLyrics = [
    '[Intro]',
    'En la noche digital',
    'Si el silencio cae hoy',
    '',
    '[Chorus]',
    'Corre por el cable de neon!',
    'Nunca dejes de brillar!'
  ].join('\n');

  console.log('2) Synthesizing English test song (2.4s intro + rapid/slow pacing)...');
  const enMp3 = path.join(TMP_DIR, 'test_english_song.mp3');
  const enSegments = [
    { start: 2.4, rate: 165, text: 'I am a ghost inside the machine' },
    // 5.5s .. 8.0s instrumental break
    { start: 8.0, rate: 185, text: 'Run through the fire and break the night' }
  ];
  synthesizeVocalSong({ outMp3: enMp3, voice: 'Samantha', segments: enSegments, totalDuration: 12.0 });

  const enLyrics = [
    'I am a ghost inside the machine',
    'Run through the fire and break the night!'
  ].join('\n');

  // Run Whisper + Forced Alignment on BOTH songs
  const esAlign = await alignLyricsWithAudio({
    audioPath: esMp3,
    lyricLines: [
      { lyricIndex: 1, text: 'En la noche digital' },
      { lyricIndex: 2, text: 'Si el silencio cae hoy' },
      { lyricIndex: 3, text: 'Corre por el cable de neon!' },
      { lyricIndex: 4, text: 'Nunca dejes de brillar!' }
    ],
    language: 'auto'
  });

  console.log('\n[Spanish Alignment Result]', {
    language: esAlign.language,
    method: esAlign.method,
    matchedRatio: esAlign.matchedRatio,
    asrText: esAlign.asrText
  });
  esAlign.lineAlignments.forEach((al, idx) => {
    const expected = esSegments[idx].start;
    const err = Math.abs(al.startTime - expected);
    console.log(
      `  Line ${al.lyricIndex}: "${al.sourceLyric}" -> [${al.startTime.toFixed(2)}s .. ${al.endTime.toFixed(2)}s] (expected ~${expected.toFixed(2)}s, err=${err.toFixed(2)}s, status=${al.status})`
    );
    assert.ok(
      err < 0.65,
      `Spanish line ${al.lyricIndex} startTime ${al.startTime}s drifted too far from expected ${expected}s (err=${err.toFixed(2)}s)`
    );
  });

  const enAlign = await alignLyricsWithAudio({
    audioPath: enMp3,
    lyricLines: [
      { lyricIndex: 1, text: 'I am a ghost inside the machine' },
      { lyricIndex: 2, text: 'Run through the fire and break the night!' }
    ],
    language: 'auto'
  });

  console.log('\n[English Alignment Result]', {
    language: enAlign.language,
    method: enAlign.method,
    matchedRatio: enAlign.matchedRatio,
    asrText: enAlign.asrText
  });
  enAlign.lineAlignments.forEach((al, idx) => {
    const expected = enSegments[idx].start;
    const err = Math.abs(al.startTime - expected);
    console.log(
      `  Line ${al.lyricIndex}: "${al.sourceLyric}" -> [${al.startTime.toFixed(2)}s .. ${al.endTime.toFixed(2)}s] (expected ~${expected.toFixed(2)}s, err=${err.toFixed(2)}s, status=${al.status})`
    );
    assert.ok(
      err < 0.65,
      `English line ${al.lyricIndex} startTime ${al.startTime}s drifted too far from expected ${expected}s (err=${err.toFixed(2)}s)`
    );
  });

  // Verify frontend timeline builder + CodeCanvasRenderer behavior & render full Spanish MP4
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      headless: 'new',
      args: [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=metal'
      ]
    });

    const page = await browser.newPage();
    await page.goto(`${baseUrl}/render.html`, { waitUntil: 'networkidle0' });

    // Load the generated MP3 over HTTP
    const esMp3Base64 = fs.readFileSync(esMp3).toString('base64');

    const payload = await page.evaluate(
      async ({ esLyrics, esAlign, esMp3Base64 }) => {
        const { transformLyricsToCode, buildCodeTimeline } = await import('/js/lyric-transformer.js');
        const { analyzeAudioArrayBuffer } = await import('/js/audio-analyzer.js');
        const { CodeCanvasRenderer, COLOR_PRESETS } = await import('/js/code-renderer.js');

        const bin = Uint8Array.from(atob(esMp3Base64), (c) => c.charCodeAt(0));
        const audioAnalysis = await analyzeAudioArrayBuffer(bin.buffer, 30);
        const compiled = transformLyricsToCode(esLyrics);
        const timeline = buildCodeTimeline(compiled, audioAnalysis.duration, audioAnalysis, {
          typingSpeedMultiplier: 1.0,
          lineAlignments: esAlign.lineAlignments
        });

        const renderer = new CodeCanvasRenderer();
        // Check t=1.5s (during 3.5s instrumental intro): sung lines must NOT have appeared yet!
        const stIntro = renderer.evaluateTimelineAt(timeline, 1.5);
        // Check t=10.2s (during 8.8..11.8s instrumental break): must NOT have jumped to lineIndex 3 ("Corre...")!
        const stBreak = renderer.evaluateTimelineAt(timeline, 10.2);

        return {
          fps: 30,
          timeline,
          audioAnalysis,
          palette: COLOR_PRESETS.neonMatrix,
          config: { bloomStrength: 0.58, crtIntensity: 0.42, dofAmount: 0.35, cameraIntensity: 1.0 },
          stIntro,
          stBreak,
          activeBreakLine: timeline.lines[stBreak.activeIndex]?.text || '',
          sungLines: timeline.lines
            .filter((l) => l.lineIndex)
            .map((l) => ({ lineIndex: l.lineIndex, start: l.startTime, end: l.endTime, text: l.text }))
        };
      },
      { esLyrics, esAlign, esMp3Base64 }
    );

    await browser.close();
    browser = null;

    console.log('\n[Synced Code Timeline Lines]');
    payload.sungLines.forEach((l) => {
      console.log(`  L${l.lineIndex}: [${l.start.toFixed(2)}s .. ${l.end.toFixed(2)}s] ${l.text}`);
    });

    // Assert NO premature reveal at t=1.5s during instrumental intro
    assert.equal(payload.stIntro.preRoll, true, 'At t=1.5s (intro silence), no sung code line should start yet');
    // Assert during instrumental break (t=10.2s) we have NOT jumped ahead to "Corre por el cable"
    assert.ok(
      !payload.activeBreakLine.includes('Corre'),
      `At t=10.2s (mid-song break), code jumped ahead prematurely to: ${payload.activeBreakLine}`
    );

    // Export MP4 of the synced Spanish track and verify it
    const outMp4 = path.join(ROOT, 'outputs', 'test-spanish-synced-1080x1920.mp4');
    const renderRes = await renderVideoToMp4({
      serverBaseUrl: baseUrl,
      payload,
      audioPath: esMp3,
      outputPath: outMp4,
      onProgress: (p) => {
        if (p.status === 'rendering' && p.frame % 120 === 0) {
          console.log(`Rendering frame ${p.frame} / ${p.totalFrames}`);
        }
      }
    });
    console.log(`\nExported synced Spanish MP4: ${renderRes.outputPath} (${renderRes.totalFrames} frames in ${renderRes.elapsedSec}s)`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }

  console.log('\nALL MULTILINGUAL FORCED ALIGNMENT & SYNC TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
