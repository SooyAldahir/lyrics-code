import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';
import {
  transformLyricsToCode,
  buildCodeTimeline,
  sliceAlignmentsForFragment
} from '../public/js/lyric-transformer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP_DIR = path.join(ROOT, 'uploads', 'frag-sync-test');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(TMP_DIR, { recursive: true });

function runCmd(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r;
}

function testUnitSlicingAndRelativeTimeline() {
  // 4:00 (240s) song with known global timestamps
  const sourceLines = [
    {
      lyricIndex: 0,
      sourceLyric: 'Early verse at twenty seconds',
      startTime: 20.0,
      endTime: 23.0,
      confidence: 1,
      status: 'aligned',
      words: [
        { word: 'Early', start: 20.0, end: 20.6, matched: true },
        { word: 'verse', start: 20.7, end: 21.2, matched: true },
        { word: 'at', start: 21.3, end: 21.6, matched: true },
        { word: 'twenty', start: 21.7, end: 22.3, matched: true },
        { word: 'seconds', start: 22.4, end: 23.0, matched: true }
      ]
    },
    // Mid-verse boundary: starts at 88.2s, crosses 90.0s ("into night" inside [90..120])
    {
      lyricIndex: 1,
      sourceLyric: 'Already gone into night',
      startTime: 88.2,
      endTime: 91.8,
      confidence: 1,
      status: 'aligned',
      words: [
        { word: 'Already', start: 88.2, end: 88.8, matched: true },
        { word: 'gone', start: 89.0, end: 89.6, matched: true },
        { word: 'into', start: 90.5, end: 91.1, matched: true },
        { word: 'night', start: 91.2, end: 91.8, matched: true }
      ]
    },
    // Line after silence gap (at 96.2s -> 6.2s relative)
    {
      lyricIndex: 2,
      sourceLyric: 'Stars align at ninety six',
      startTime: 96.2,
      endTime: 99.4,
      confidence: 1,
      status: 'aligned',
      words: [
        { word: 'Stars', start: 96.2, end: 96.7, matched: true },
        { word: 'align', start: 96.8, end: 97.4, matched: true },
        { word: 'at', start: 97.5, end: 97.8, matched: true },
        { word: 'ninety', start: 98.0, end: 98.6, matched: true },
        { word: 'six', start: 98.7, end: 99.4, matched: true }
      ]
    },
    // Line starting outside fragment [90..120]
    {
      lyricIndex: 3,
      sourceLyric: 'Late chorus past two minutes',
      startTime: 121.0,
      endTime: 124.0,
      confidence: 1,
      status: 'aligned',
      words: [
        { word: 'Late', start: 121.0, end: 121.5, matched: true },
        { word: 'chorus', start: 121.6, end: 122.2, matched: true },
        { word: 'past', start: 122.3, end: 122.8, matched: true },
        { word: 'two', start: 122.9, end: 123.3, matched: true },
        { word: 'minutes', start: 123.4, end: 124.0, matched: true }
      ]
    }
  ];

  const snapshot = JSON.stringify(sourceLines);
  const sliced = sliceAlignmentsForFragment(sourceLines, 90, 120);

  // Must NOT mutate original global timestamps
  assert.equal(JSON.stringify(sourceLines), snapshot, 'Global alignments must remain immutable');

  assert.equal(sliced.alignments.length, 2, 'Only 2 lines have words inside [90..120]');
  assert.equal(sliced.alignments[0].sourceLyric, 'into night', 'Mid-verse start must exclude words before 90s');
  assert.equal(sliced.alignments[0].startTime, 0.5, 'First kept word starts at 90.5 - 90 = 0.5s');
  assert.equal(sliced.alignments[0].globalStartTime, 90.5);
  assert.equal(sliced.alignments[1].sourceLyric, 'Stars align at ninety six');
  assert.equal(sliced.alignments[1].startTime, 6.2, '96.2 - 90 = 6.2s relative');

  // Test leading silence preservation (e.g. fragment starts at 93.0s, first word at 96.2s -> 3.2s silence)
  const silenceSlice = sliceAlignmentsForFragment(sourceLines, 93, 120);
  assert.equal(silenceSlice.alignments.length, 1);
  assert.equal(silenceSlice.alignments[0].startTime, 3.2, 'Should preserve 3.2s initial silence before voice');
  const compiledSilence = transformLyricsToCode(silenceSlice.lyricsText);
  const tlSilence = buildCodeTimeline(compiledSilence, 27, null, { lineAlignments: silenceSlice.alignments });
  const vocalLines = tlSilence.lines.filter((l) => l.lineIndex === silenceSlice.alignments[0].lyricIndex);
  assert.ok(vocalLines.length > 0, 'Vocal code line should be built');
  assert.ok(vocalLines[0].startTime >= 3.1, `Vocal line must not appear before 3.2s silence (got ${vocalLines[0].startTime})`);

  // Test line-level (no word array) mid-verse fallback slicing
  const lineOnly = [
    { lyricIndex: 0, sourceLyric: 'one two three four five six', startTime: 87.0, endTime: 93.0, confidence: 0.7, status: 'line-sync', words: [] }
  ];
  const slicedLineOnly = sliceAlignmentsForFragment(lineOnly, 90, 120);
  assert.equal(slicedLineOnly.alignments.length, 1);
  assert.ok(
    slicedLineOnly.alignments[0].words.length < 6 && slicedLineOnly.alignments[0].words.length >= 2,
    `Line-only mid-verse should filter words cleanly (got ${slicedLineOnly.alignments[0].words.length})`
  );
  console.log('[Unit] Word-level & silence-preserving fragment slicing assertions PASSED');
}

async function testBrowserFragmentSync() {
  const fullMp3 = path.join(TMP_DIR, 'full_4m00s.mp3');
  runCmd('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', 'sine=frequency=220:duration=240',
    '-af', 'volume=0.15,tremolo=f=2:d=0.4',
    '-c:a', 'libmp3lame',
    '-b:a', '128k',
    fullMp3
  ]);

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
      protocolTimeout: 300000,
      args: [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=metal',
        '--autoplay-policy=no-user-gesture-required'
      ]
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    let alignCallCount = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().endsWith('/api/align') && req.method() === 'POST') {
        alignCallCount += 1;
        // Return full-song timestamps across [0..240s] including silence gaps
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            method: 'whisper-forced-alignment',
            language: 'en',
            matchedRatio: 1.0,
            matchedWordsCount: 15,
            totalLyricWords: 15,
            lineAlignments: [
              {
                lyricIndex: 0,
                sourceLyric: 'Intro words at twenty',
                startTime: 20.0,
                endTime: 23.0,
                confidence: 0.99,
                status: 'aligned',
                words: [
                  { word: 'Intro', start: 20.0, end: 20.6, matched: true },
                  { word: 'words', start: 20.7, end: 21.3, matched: true },
                  { word: 'at', start: 21.4, end: 21.8, matched: true },
                  { word: 'twenty', start: 22.0, end: 23.0, matched: true }
                ]
              },
              {
                lyricIndex: 1,
                sourceLyric: 'Verse at fifty seconds',
                startTime: 50.0,
                endTime: 53.5,
                confidence: 0.99,
                status: 'aligned',
                words: [
                  { word: 'Verse', start: 50.0, end: 50.7, matched: true },
                  { word: 'at', start: 50.8, end: 51.2, matched: true },
                  { word: 'fifty', start: 51.3, end: 52.1, matched: true },
                  { word: 'seconds', start: 52.2, end: 53.5, matched: true }
                ]
              },
              {
                lyricIndex: 2,
                sourceLyric: 'Voice enters late here',
                startTime: 94.2,
                endTime: 97.6,
                confidence: 0.99,
                status: 'aligned',
                words: [
                  { word: 'Voice', start: 94.2, end: 94.9, matched: true },
                  { word: 'enters', start: 95.0, end: 95.8, matched: true },
                  { word: 'late', start: 96.0, end: 96.7, matched: true },
                  { word: 'here', start: 96.8, end: 97.6, matched: true }
                ]
              },
              {
                lyricIndex: 3,
                sourceLyric: 'Chorus after two minutes',
                startTime: 130.0,
                endTime: 133.0,
                confidence: 0.99,
                status: 'aligned',
                words: [
                  { word: 'Chorus', start: 130.0, end: 130.7, matched: true },
                  { word: 'after', start: 130.8, end: 131.4, matched: true },
                  { word: 'two', start: 131.5, end: 132.1, matched: true },
                  { word: 'minutes', start: 132.2, end: 133.0, matched: true }
                ]
              }
            ]
          })
        });
        return;
      }
      req.continue();
    });

    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });

    // Paste full 4:00 lyrics and compile
    const fullLyrics = [
      'Intro words at twenty',
      'Verse at fifty seconds',
      'Voice enters late here',
      'Chorus after two minutes'
    ].join('\n');
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.$eval('#lyrics-input', (el, txt) => {
      el.value = txt;
    }, fullLyrics);
    await page.click('#btn-transform');

    // Upload 4:00 full audio (does NOT auto-align on upload — waits for fragment or full range alignment)
    await page.click('.tab-btn[data-tab="tab-search"]');
    const fileInput = await page.$('#audio-file-input');
    await fileInput.uploadFile(fullMp3);
    await page.waitForFunction(
      () => document.getElementById('frag-available-label')?.textContent?.includes('4:00'),
      { timeout: 15000 }
    );
    assert.equal(alignCallCount, 0, 'Upload alone must not prematurely force-align full audio');

    // Explicitly set full 0:00 -> 4:00 range to test global alignment -> multi-fragment slicing
    await page.$eval('#frag-end', (el) => {
      el.value = '4:00';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('.tab-btn[data-tab="tab-sync"]');
    await page.click('#btn-auto-align');
    await page.waitForFunction(
      () => document.getElementById('sync-match-badge')?.textContent?.includes('100%'),
      { timeout: 10000 }
    );
    assert.equal(alignCallCount, 1, 'Forced alignment should run once for full song');
    await page.click('.tab-btn[data-tab="tab-search"]');

    // Select 01:30 (90s) -> 02:00 (120s) where voice starts at 94.2s (4.2s relative)
    await page.$eval('#frag-start', (el) => {
      el.value = '1:30';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '2:00';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#btn-apply-fragment');
    await new Promise((r) => setTimeout(r, 300));

    const frag90Info = await page.evaluate(() => ({
      lyrics: document.getElementById('lyrics-input').value,
      fragDur: document.getElementById('frag-duration-label').textContent,
      telemetry: document.getElementById('telemetry-time').textContent,
      audioTime: document.getElementById('preview-audio').currentTime,
      syncRowStart: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value
    }));
    console.log('[Browser Fragment 01:30-02:00]', frag90Info);
    assert.ok(frag90Info.fragDur.includes('0:30'), 'Duration should be 0:30');
    assert.ok(frag90Info.telemetry.includes('/ 30.00s'), `Timeline duration should be 30.00s, got ${frag90Info.telemetry}`);
    assert.equal(frag90Info.lyrics.trim(), 'Voice enters late here', 'Only words inside [1:30..2:00] should appear');
    assert.ok(
      Math.abs(parseFloat(frag90Info.syncRowStart) - 4.2) < 0.05,
      `First line relative start should preserve 4.2s silence, got ${frag90Info.syncRowStart}`
    );
    assert.ok(Math.abs(frag90Info.audioTime - 90) < 0.5, `Audio element should seek to 90s, got ${frag90Info.audioTime}`);

    // Play -> Pause -> Scrub -> Resume inside [90..120]
    await page.click('#btn-play');
    await new Promise((r) => setTimeout(r, 600));
    const playingSnap = await page.evaluate(() => ({
      btnText: document.getElementById('btn-play').textContent,
      audioTime: document.getElementById('preview-audio').currentTime,
      telemetry: document.getElementById('telemetry-time').textContent
    }));
    console.log('[Playing inside 01:30-02:00]', playingSnap);
    assert.ok(playingSnap.btnText.includes('Pause'), 'Playback must stay active without aborting on seek');
    assert.ok(playingSnap.audioTime >= 90.0 && playingSnap.audioTime < 120.0, 'Audio must play inside fragment');

    await page.click('#btn-play'); // Pause
    await page.$eval('#scrub-slider', (el) => {
      el.value = '10.00';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await new Promise((r) => setTimeout(r, 200));
    const scrubbedSnap = await page.evaluate(() => ({
      audioTime: document.getElementById('preview-audio').currentTime,
      telemetry: document.getElementById('telemetry-time').textContent
    }));
    assert.ok(Math.abs(scrubbedSnap.audioTime - 100.0) < 0.5, `Scrubbing 10s should seek audio to 100s, got ${scrubbedSnap.audioTime}`);
    assert.ok(scrubbedSnap.telemetry.startsWith('10.00s / 30.00s'), `Scrub telemetry mismatch: ${scrubbedSnap.telemetry}`);

    // Switch fragment live to 00:45 (45s) -> 01:15 (75s) WITHOUT re-running /api/align
    await page.$eval('#frag-start', (el) => {
      el.value = '0:45';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:15';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await new Promise((r) => setTimeout(r, 300));

    const frag45Info = await page.evaluate(() => ({
      lyrics: document.getElementById('lyrics-input').value,
      syncRowStart: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value,
      audioTime: document.getElementById('preview-audio').currentTime
    }));
    console.log('[Switched Fragment 00:45-01:15]', frag45Info);
    assert.equal(alignCallCount, 1, 'Switching fragments must NOT re-run Whisper alignment');
    assert.equal(frag45Info.lyrics.trim(), 'Verse at fifty seconds', 'New fragment must show [0:45..1:15] lyrics');
    assert.ok(
      Math.abs(parseFloat(frag45Info.syncRowStart) - 5.0) < 0.05,
      `50.0s global - 45.0s start should equal 5.0s relative, got ${frag45Info.syncRowStart}`
    );
    assert.ok(Math.abs(frag45Info.audioTime - 45) < 0.5, `Audio element should seek to 45s, got ${frag45Info.audioTime}`);

    console.log('\nALL FRAGMENT SYNC E2E TESTS PASSED!');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

testUnitSlicingAndRelativeTimeline();
await testBrowserFragmentSync();
