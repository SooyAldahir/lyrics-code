import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP_DIR = path.join(ROOT, 'uploads', 'free-frag-test');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(TMP_DIR, { recursive: true });

function runCmd(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r;
}

async function main() {
  // Create a 3:45 (225s) authorized local MP3 test audio cleanly in <2s via ffmpeg
  const fullMp3 = path.join(TMP_DIR, 'full_song_3m45s.mp3');
  runCmd('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', 'sine=frequency=220:duration=225',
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
        '--use-angle=metal'
      ]
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });

    // 1. Test Catalog 30s Preview Limit UX
    await page.type('#search-track', 'Blinding Lights');
    await page.type('#search-artist', 'The Weeknd');
    await page.click('#btn-search-music');
    await page.waitForSelector('.search-card', { timeout: 15000 });
    await page.click('.search-card');
    await page.waitForFunction(
      () => document.getElementById('frag-available-label')?.textContent?.includes('Preview proveedor'),
      { timeout: 25000 }
    );

    const previewInfo = await page.evaluate(() => ({
      avail: document.getElementById('frag-available-label').textContent,
      warning: document.getElementById('fragment-warning').textContent
    }));
    console.log('[Scenario A: 30s Catalog Preview]', previewInfo);
    assert.ok(previewInfo.avail.includes('0:30'), 'Should display 0:30 available');
    assert.ok(previewInfo.warning.includes('vista previa'), 'Should clearly warn about 30s provider limit');

    // Verify entering 1:20 on a 30s preview clamps cleanly to [0..30s] (never fakes full access)
    await page.$eval('#frag-start', (el) => {
      el.value = '1:20';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const clampedStart = await page.$eval('#frag-start', (el) => el.value);
    assert.ok(clampedStart.startsWith('0:2'), `Expected clamped start inside 30s, got ${clampedStart}`);

    // 2. Test Full Local Audio (3:45 = 225s) + Free Selection 1:20 -> 1:50 (30s)
    const fileInput = await page.$('#audio-file-input');
    await fileInput.uploadFile(fullMp3);
    await page.waitForFunction(
      () => document.getElementById('frag-available-label')?.textContent?.includes('3:45'),
      { timeout: 15000 }
    );

    // Ensure selecting another LRCLIB track now PRESERVES the 3:45 full local audio!
    await page.click('.search-card');
    await new Promise((r) => setTimeout(r, 1200));
    const afterReselectAvail = await page.$eval('#frag-available-label', (el) => el.textContent);
    console.log('[Scenario B: Full 3:45 Audio Preserved]', afterReselectAvail);
    assert.ok(afterReselectAvail.includes('3:45'), 'Full local 3:45 audio must NOT be overwritten by 30s preview');

    // Set Start = 1:20 (80s), End = 1:50 (110s)
    await page.$eval('#frag-start', (el) => {
      el.value = '1:20';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:50';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const durLabel = await page.$eval('#frag-duration-label', (el) => el.textContent);
    console.log('[Selected 1:20 -> 1:50 Duration]', durLabel);
    assert.ok(durLabel.includes('0:30 (30.0s)'), `Expected 0:30 (30.0s), got ${durLabel}`);

    // Click Play Fragment and verify audioEl starts at 80s and lyrics match 1:20..1:50!
    await page.click('#btn-play-fragment');
    await new Promise((r) => setTimeout(r, 500));
    const playState = await page.evaluate(() => ({
      audioCurrentTime: document.getElementById('preview-audio').currentTime,
      scrubMax: document.getElementById('scrub-slider').max,
      codeText: document.getElementById('code-editor').value,
      alignStatus: document.getElementById('align-status').textContent
    }));
    console.log('[Playback at 1:20..1:50]', {
      audioCurrentTime: playState.audioCurrentTime.toFixed(2),
      scrubMax: playState.scrubMax,
      alignStatus: playState.alignStatus,
      codeLines: playState.codeText.split('\n').length,
      codeSample: playState.codeText.split('\n').slice(0, 4).join(' | ')
    });
    assert.ok(playState.audioCurrentTime >= 79.8 && playState.audioCurrentTime <= 82.0, `Expected audio at ~80s, got ${playState.audioCurrentTime}`);
    assert.equal(playState.scrubMax, '30.00');
    assert.ok(playState.codeText.split('\n').length >= 5, 'Expected code lines generated for 1:20..1:50 LRCLIB fragment');

    // Stop playback and test dragging the green selection region on the canvas to ~2:10
    await page.click('#btn-play-fragment');
    const canvasBox = await page.$eval('#fragment-timeline-canvas', (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    // Window [80..110] out of 225s sits at center x = (95/225)*width
    const startX = canvasBox.left + (95 / 225) * canvasBox.width;
    const endX = canvasBox.left + (145 / 225) * canvasBox.width;
    const midY = canvasBox.top + canvasBox.height / 2;
    await page.mouse.move(startX, midY);
    await page.mouse.down();
    await page.mouse.move(endX, midY, { steps: 6 });
    await page.mouse.up();

    const draggedRange = await page.evaluate(() => ({
      start: document.getElementById('frag-start').value,
      end: document.getElementById('frag-end').value,
      dur: document.getElementById('frag-duration-label').textContent
    }));
    console.log('[After Canvas Drag]', draggedRange);
    assert.ok(draggedRange.start.startsWith('2:'), `Expected dragged start in 2:xx range, got ${draggedRange.start}`);
    assert.ok(draggedRange.dur.includes('30.0s'), 'Dragging window body must preserve 30.0s duration');

    // Confirm fragment back at 1:20 -> 1:50 and export MP4 via UI!
    await page.$eval('#frag-start', (el) => {
      el.value = '1:20';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:50';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#btn-apply-fragment');

    // Switch to Tab 5 (MP4) and trigger Export!
    await page.click('[data-tab="tab-export"]');
    await page.click('#btn-render-mp4');
    await page.waitForFunction(
      () => {
        const res = document.getElementById('export-result-box');
        const txt = document.getElementById('render-status-text')?.textContent || '';
        if (txt.startsWith('Error:')) throw new Error(txt);
        return res && !res.classList.contains('hidden');
      },
      { timeout: 220000, polling: 1000 }
    );

    const videoSrc = await page.$eval('#exported-video', (el) => el.getAttribute('src'));
    const exportedFile = path.join(ROOT, 'outputs', path.basename(videoSrc));
    console.log('[Exported 1:20->1:50 Fragment MP4]', exportedFile);

    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,duration', '-of', 'json', exportedFile],
      { encoding: 'utf-8' }
    );
    const pJson = JSON.parse(probe.stdout);
    const vStream = pJson.streams.find((s) => s.width);
    const aStream = pJson.streams.find((s) => s.codec_name === 'aac');
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.r_frame_rate, '30/1');
    assert.ok(Math.abs(parseFloat(vStream.duration) - 30.0) < 0.25, `Expected 30.0s video, got ${vStream.duration}`);
    assert.ok(Math.abs(parseFloat(aStream.duration) - 30.0) < 0.25, `Expected 30.0s audio, got ${aStream.duration}`);

    console.log('ALL FREE-RANGE FRAGMENT SELECTION, DRAG, SYNC & MP4 EXPORT TESTS PASSED!');
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
