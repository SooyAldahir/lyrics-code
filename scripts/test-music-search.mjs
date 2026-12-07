import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';
import {
  isAllowedPreviewUrl,
  parseSyncedLrc,
  parseLyricsfileWordSync
} from '../music-search.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function main() {
  // 1. Unit checks: allowed preview hosts & no invented timestamps
  assert.equal(isAllowedPreviewUrl('https://audio-ssl.itunes.apple.com/itunes-assets/test.m4a'), true);
  assert.equal(isAllowedPreviewUrl('https://cdnt-preview.dzcdn.net/api/1/test.mp3'), true);
  assert.equal(isAllowedPreviewUrl('https://www.youtube.com/watch?v=12345'), false);
  assert.equal(isAllowedPreviewUrl('http://audio-ssl.itunes.apple.com/test.m4a'), false);
  assert.deepEqual(parseSyncedLrc('Just plain unsynced lyrics\nNo timestamps here'), []);

  // Verify word-sync YAML parser
  const sampleYaml = `version: '1.0'
lines:
- text: Same block where my friend died
  start_ms: 1870
  end_ms: 2985
  words:
  - text: 'Same '
    start_ms: 1870
  - text: 'block '
    start_ms: 2152
`;
  const parsedYaml = parseLyricsfileWordSync(sampleYaml);
  assert.equal(parsedYaml.length, 1);
  assert.equal(parsedYaml[0].words.length, 2);
  assert.equal(parsedYaml[0].words[0].start, 1.87);
  assert.equal(parsedYaml[0].words[1].start, 2.152);

  // 2. Start live Express server and test full HTTP search + LRCLIB + preview + fragment MP4 export
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser;
  try {
    // 2a. Nonexistent song handling
    const missRes = await fetch(`${baseUrl}/api/music/search?track=zzzxxyy_nonexistent_999111`);
    assert.equal(missRes.status, 200);
    const missJson = await missRes.json();
    assert.equal(missJson.results.length, 0);

    // 2b. Word-sync check via LRCLIB search
    const wsRes = await fetch(`${baseUrl}/api/music/search?track=Bad+Guy`);
    const wsJson = await wsRes.json();
    assert.ok(wsJson.results.length > 0, 'Expected search results for Bad Guy');
    const wordSyncCandidate = wsJson.results.find((r) => r.hasWordSync);
    if (wordSyncCandidate) {
      const detailRes = await fetch(`${baseUrl}/api/music/track/${wordSyncCandidate.lrclibId}`);
      const detail = await detailRes.json();
      assert.equal(detail.syncMode, 'word');
      assert.ok(detail.lines[0].words.length > 0, 'Expected word-level timings from lyricsfile YAML');
      console.log(`Verified hasWordSync track: "${detail.trackName}" (${detail.lines.length} word-synced lines)`);
    }

    // 2c. Real song search ("Blinding Lights" by "The Weeknd")
    const searchRes = await fetch(`${baseUrl}/api/music/search?track=Blinding+Lights&artist=The+Weeknd`);
    assert.equal(searchRes.status, 200);
    const searchData = await searchRes.json();
    assert.ok(searchData.results.length > 0, 'Expected LRCLIB search results');

    // Pick best result that has BOTH syncedLyrics and authorized previewUrl
    const picked = searchData.results.find((r) => r.hasSyncedLyrics && r.previewUrl);
    assert.ok(picked, 'Expected a result with syncedLyrics and authorized previewUrl');
    console.log('Selected Track:', {
      trackName: picked.trackName,
      artistName: picked.artistName,
      albumName: picked.albumName,
      duration: picked.duration,
      artworkUrl: Boolean(picked.artworkUrl),
      previewSource: picked.previewSource,
      hasSyncedLyrics: picked.hasSyncedLyrics
    });

    const trackRes = await fetch(`${baseUrl}/api/music/track/${picked.lrclibId}`);
    const trackDetail = await trackRes.json();
    assert.ok(trackDetail.lines.length > 5, 'Expected synced lines from LRCLIB');

    // 2d. Fetch authorized preview audio through proxy & align to LRCLIB verses
    const previewAudioRes = await fetch(`${baseUrl}/api/music/preview-audio?url=${encodeURIComponent(picked.previewUrl)}`);
    assert.equal(previewAudioRes.status, 200);
    const previewBuf = Buffer.from(await previewAudioRes.arrayBuffer());
    assert.ok(previewBuf.length > 20000, 'Expected valid preview audio bytes');

    const alignPrevRes = await fetch(`${baseUrl}/api/music/align-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        previewUrl: picked.previewUrl,
        lrclibLines: trackDetail.lines,
        language: 'auto'
      })
    });
    assert.equal(alignPrevRes.status, 200);
    const alignPrevData = await alignPrevRes.json();
    console.log('Preview Alignment:', {
      matched: alignPrevData.matched,
      method: alignPrevData.method,
      linesMatched: alignPrevData.lines?.length,
      duration: alignPrevData.duration,
      asrText: alignPrevData.asrText
    });
    assert.equal(alignPrevData.matched, true, 'Expected Whisper + LRCLIB preview alignment match');
    assert.ok(alignPrevData.lines.length >= 2, 'Expected multiple matched LRCLIB lines in 30s preview');

    // 2e. Use frontend modules to slice fragment [2.0s .. 14.0s] (12.0s duration) & compile code
    browser = await puppeteer.launch({
      executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
      headless: 'new',
      args: ['--headless=new', '--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    await page.goto(`${baseUrl}/render.html`, { waitUntil: 'networkidle0' });

    const fragStart = 2.0;
    const fragEnd = 14.0;
    const previewBase64 = previewBuf.toString('base64');

    const payload = await page.evaluate(
      async ({ alignLines, previewBase64, fragStart, fragEnd }) => {
        const { transformLyricsToCode, buildCodeTimeline, sliceAlignmentsForFragment } = await import('/js/lyric-transformer.js');
        const { analyzeAudioArrayBuffer, sliceAudioAnalysis } = await import('/js/audio-analyzer.js');
        const { COLOR_PRESETS } = await import('/js/code-renderer.js');

        const rawBytes = Uint8Array.from(atob(previewBase64), (c) => c.charCodeAt(0));
        const rawAnalysis = await analyzeAudioArrayBuffer(rawBytes.buffer, 30);
        const audioAnalysis = sliceAudioAnalysis(rawAnalysis, fragStart, fragEnd);

        const sliced = sliceAlignmentsForFragment(alignLines, fragStart, fragEnd);
        const compiled = transformLyricsToCode(sliced.lyricsText);
        const timeline = buildCodeTimeline(compiled, audioAnalysis.duration, audioAnalysis, {
          typingSpeedMultiplier: 1.0,
          lineAlignments: sliced.alignments
        });

        return {
          fps: 30,
          timeline,
          audioAnalysis,
          palette: COLOR_PRESETS.neonMatrix,
          config: { bloomStrength: 0.58, crtIntensity: 0.42, dofAmount: 0.35, cameraIntensity: 1.0 },
          codeText: compiled.codeText
        };
      },
      { alignLines: alignPrevData.lines, previewBase64, fragStart, fragEnd }
    );

    await browser.close();
    browser = null;

    console.log('--- Fragment Source Code ---');
    console.log(payload.codeText);
    console.log('----------------------------');

    // 2f. Export MP4 via POST /api/render with fragmentStart/fragmentEnd + authorized previewUrl
    const fd = new FormData();
    fd.append('previewUrl', picked.previewUrl);
    fd.append('fragmentStart', String(fragStart));
    fd.append('fragmentEnd', String(fragEnd));
    fd.append('payload', JSON.stringify(payload));

    const renderStart = await fetch(`${baseUrl}/api/render`, { method: 'POST', body: fd });
    assert.equal(renderStart.status, 200);
    const { jobId } = await renderStart.json();

    // Poll SSE stream until done
    const sseText = await (await fetch(`${baseUrl}/api/render/${jobId}/events`)).text();
    const lines = sseText.split('\n').filter((l) => l.startsWith('data: '));
    const lastEvt = JSON.parse(lines[lines.length - 1].slice(6));
    assert.equal(lastEvt.status, 'done', `Render failed: ${JSON.stringify(lastEvt)}`);

    const exportedPath = path.join(ROOT, 'outputs', path.basename(lastEvt.videoUrl));
    console.log('Exported Fragment MP4:', exportedPath);

    // 2g. Verify exported MP4 stream integrity & exact 12.0s fragment duration
    const ffCheck = spawnSync('ffmpeg', ['-v', 'error', '-i', exportedPath, '-f', 'null', '-'], { encoding: 'utf-8' });
    assert.equal(ffCheck.status, 0, ffCheck.stderr);

    const probe = spawnSync(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'stream=codec_name,width,height,r_frame_rate,duration',
        '-of', 'json',
        exportedPath
      ],
      { encoding: 'utf-8' }
    );
    const pJson = JSON.parse(probe.stdout);
    const vStream = pJson.streams.find((s) => s.width);
    const aStream = pJson.streams.find((s) => s.codec_name === 'aac');
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.r_frame_rate, '30/1');
    assert.ok(Math.abs(parseFloat(vStream.duration) - 12.0) < 0.2, `Unexpected video duration: ${vStream.duration}`);
    assert.ok(aStream && Math.abs(parseFloat(aStream.duration) - 12.0) < 0.2, `Unexpected audio duration: ${aStream?.duration}`);

    console.log('ALL MUSIC SEARCH, LRCLIB SYNC, FRAGMENT & MP4 EXPORT TESTS PASSED!');
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
