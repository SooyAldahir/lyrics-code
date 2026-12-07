import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TMP_DIR = path.join(ROOT, 'uploads', 'manual-sync-test');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(TMP_DIR, { recursive: true });

function runCmd(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r;
}

async function main() {
  // Generate 90s spoken audio clip cleanly using macOS `say` + `ffmpeg` if available, else sine
  const rawWav = path.join(TMP_DIR, 'frag_voice_test.m4a');
  const voiceAiff = path.join(TMP_DIR, 'voice_60s.aiff');
  const hasSay = spawnSync('which', ['say']).status === 0;
  if (hasSay) {
    runCmd('say', [
      '-v', 'Samantha',
      '-o', voiceAiff,
      'Midnight shadows crossing the wire. Neon echoes lifting us higher.'
    ]);
    // Place spoken voice cleanly at t=62s inside a 90s track (`[1:00..1:30]` fragment test!)
    runCmd('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=110:duration=90',
      '-i', voiceAiff,
      '-filter_complex', '[0:a]volume=0.05[bg];[1:a]adelay=62000|62000,volume=0.9[fg];[bg][fg]amix=inputs=2:duration=first',
      '-c:a', 'aac', '-b:a', '128k',
      rawWav
    ]);
  } else {
    runCmd('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=90',
      '-c:a', 'aac', '-b:a', '128k',
      rawWav
    ]);
  }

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
      protocolTimeout: 180000,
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
    page.on('pageerror', (err) => console.error('[PAGEERROR]', err));
    await page.setViewport({ width: 1280, height: 900 });

    await page.evaluateOnNewDocument(() => {
      window.__capturedAlignForms = [];
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (typeof input === 'string' && input.endsWith('/api/align') && init?.body instanceof FormData) {
          const audioField = init.body.get('audio');
          window.__capturedAlignForms.push({
            lyricLines: JSON.parse(init.body.get('lyricLines') || '[]'),
            fragmentStart: init.body.get('fragmentStart'),
            fragmentEnd: init.body.get('fragmentEnd'),
            clientSlicedFragment: init.body.get('clientSlicedFragment'),
            audioFileName: audioField?.name || null,
            audioSize: audioField?.size || 0,
            language: init.body.get('language')
          });
        }
        return origFetch(input, init);
      };
    });

    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.getElementById('lyrics-input')?.value?.includes('terminal'));

    // 1. Upload audio BEFORE replacing demo lyrics -> must NOT auto-align demo lyrics!
    await page.click('.tab-btn[data-tab="tab-audio"]');
    const fileInput = await page.$('#audio-file-input');
    await fileInput.uploadFile(rawWav);
    await page.waitForFunction(
      () => document.getElementById('frag-available-label')?.textContent?.includes('1:30'),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 300));
    const earlyCalls = await page.evaluate(() => window.__capturedAlignForms.length);
    assert.equal(earlyCalls, 0, 'Demo lyrics must NOT auto-align against uploaded user audio');

    // 2. Select fragment [1:00 -> 1:30] FIRST, apply fragment
    await page.click('.tab-btn[data-tab="tab-search"]');
    await page.$eval('#frag-start', (el) => {
      el.value = '1:00';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:30';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#btn-apply-fragment');

    // 3. Now user types/pastes THEIR OWN 2 lines WITHOUT clicking Transform first!
    const customLyrics = 'Midnight shadows crossing the wire\nNeon echoes lifting us higher';
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.evaluate((txt) => {
      const el = document.getElementById('lyrics-input');
      el.value = txt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, customLyrics);
    await new Promise((r) => setTimeout(r, 250));

    // Verify codeEditor IMMEDIATELY compiled user's exact lyrics without demo leftovers
    const editorAfterPaste = await page.$eval('#code-editor', (el) => el.value);
    assert.ok(editorAfterPaste.includes('midnight'), `Expected compiled user words, got: ${editorAfterPaste}`);
    assert.ok(!editorAfterPaste.includes('terminal'), 'Must never retain demo lyrics after user input');

    // 4. Click Auto-Align in Tab 3 -> must send USER'S exact lyrics + fragment [60..90] to real Whisper!
    await page.click('.tab-btn[data-tab="tab-sync"]');
    await page.click('#btn-auto-align');
    await page.waitForFunction(
      () => {
        const badge = document.getElementById('sync-match-badge')?.textContent || '';
        return badge !== '...' && badge !== 'Pendiente' && badge !== '—';
      },
      { timeout: 60000 }
    );

    const alignRequests = await page.evaluate(() => window.__capturedAlignForms);
    assert.equal(alignRequests.length, 1, 'Expected exactly 1 real /api/align call');
    assert.equal(alignRequests[0].lyricLines[0].text, 'Midnight shadows crossing the wire');
    assert.equal(alignRequests[0].lyricLines[1].text, 'Neon echoes lifting us higher');
    assert.equal(alignRequests[0].fragmentStart, '60');
    assert.equal(alignRequests[0].fragmentEnd, '90');
    assert.equal(alignRequests[0].clientSlicedFragment, 'true');
    assert.equal(alignRequests[0].audioFileName, 'fragment.wav');
    assert.ok(
      alignRequests[0].audioSize >= 940000 && alignRequests[0].audioSize <= 980000,
      `Expected ~960KB 30s 16kHz WAV fragment, got ${alignRequests[0].audioSize}`
    );

    const syncAfterAlign = await page.evaluate(() => ({
      lyricsVal: document.getElementById('lyrics-input').value,
      codeVal: document.getElementById('code-editor').value,
      badge: document.getElementById('sync-match-badge').textContent,
      row0: document.querySelector('#sync-list .sync-row .sync-lyric')?.textContent,
      row0Start: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value
    }));
    console.log('[Manual Fragment Sync After Whisper]', syncAfterAlign);
    assert.ok(syncAfterAlign.row0?.includes('Midnight shadows'), `Expected user verse in sync inspector, got ${syncAfterAlign.row0}`);
    assert.ok(syncAfterAlign.codeVal.includes('midnight'), 'Code editor must reflect user lyrics');
    assert.ok(!syncAfterAlign.lyricsVal.includes('terminal'), 'Lyrics input must keep user lyrics');
    if (hasSay) {
      // Voice starts at 62s inside [60..90], so relative startTime should be ~2.0s!
      const startSec = parseFloat(syncAfterAlign.row0Start);
      assert.ok(startSec >= 1.2 && startSec <= 3.5, `Expected ~2.0s relative start in [60..90], got ${startSec}`);
    }

    // 5. Clicking Play Fragment in Tab 1 afterwards must NOT overwrite manual lyrics with old/empty state!
    await page.click('.tab-btn[data-tab="tab-search"]');
    await page.click('#btn-play-fragment');
    await new Promise((r) => setTimeout(r, 300));
    await page.click('#btn-play-fragment'); // stop

    const afterPlaySnap = await page.evaluate(() => ({
      lyricsVal: document.getElementById('lyrics-input').value,
      row0Start: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value
    }));
    assert.equal(afterPlaySnap.lyricsVal, customLyrics, 'Play Fragment must preserve aligned manual lyrics');
    assert.equal(afterPlaySnap.row0Start, syncAfterAlign.row0Start, 'Play Fragment must preserve manual alignment timings');

    // 6. Verify replacing 4 lines with 4 completely different lines does NOT carry over stale words/alignments
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    const fourLineNew = 'Alpha one\nBeta two\nGamma three\nDelta four';
    await page.evaluate((txt) => {
      const el = document.getElementById('lyrics-input');
      el.value = txt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, fourLineNew);
    await new Promise((r) => setTimeout(r, 250));
    const syncRows4 = await page.$$eval('#sync-list .sync-row .sync-lyric', (els) => els.map((e) => e.textContent));
    assert.equal(syncRows4.length, 4);
    assert.ok(syncRows4[0].includes('Alpha one'), `Sync inspector must show new song lines, got ${syncRows4[0]}`);

    // 7. CRITICAL CASE: User picks fragment [1:00 -> 1:30] WITHOUT pressing "Confirmar Fragmento",
    //    pastes manual lyrics, and presses "Auto-Alinear" -> must STILL align to [60..90]!
    await page.click('#btn-load-demo');
    await page.waitForFunction(
      () =>
        document.getElementById('lyrics-input')?.value?.includes('terminal') &&
        document.getElementById('audio-name')?.textContent === 'neon-syntax-demo.mp3' &&
        document.getElementById('audio-stats')?.textContent?.includes('beats detectados') &&
        document.getElementById('sync-match-badge')?.textContent === '—',
      { timeout: 15000 }
    );

    await page.click('.tab-btn[data-tab="tab-audio"]');
    await page.$eval('#audio-file-input', (el) => { el.value = ''; });
    await fileInput.uploadFile(rawWav);
    await page.waitForFunction(
      () =>
        document.getElementById('audio-name')?.textContent?.includes('frag_voice_test') &&
        document.getElementById('audio-stats')?.textContent?.includes('90.0s') &&
        document.getElementById('frag-available-label')?.textContent?.includes('1:30'),
      { timeout: 15000 }
    );

    // Edit fragment inputs WITHOUT clicking Confirmar Fragmento!
    await page.click('.tab-btn[data-tab="tab-search"]');
    await page.$eval('#frag-start', (el) => {
      el.value = '1:00';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:30';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Paste manual fragment lyrics directly (no Transform click) and click Auto-Align directly!
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.evaluate((txt) => {
      const el = document.getElementById('lyrics-input');
      el.value = txt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, customLyrics);
    await new Promise((r) => setTimeout(r, 250));

    await page.click('.tab-btn[data-tab="tab-sync"]');
    await page.evaluate(() => { window.__capturedAlignForms = []; });
    await page.click('#btn-auto-align');
    await page.waitForFunction(
      () => {
        const badge = document.getElementById('sync-match-badge')?.textContent || '';
        return badge !== '...' && badge !== 'Pendiente' && badge !== '—' && badge !== 'Estimado';
      },
      { timeout: 60000 }
    );

    const unconfirmedResult = await page.evaluate(() => ({
      forms: window.__capturedAlignForms,
      telemetry: document.getElementById('telemetry-time').textContent,
      row0Start: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value,
      audioTime: document.getElementById('preview-audio').currentTime
    }));
    console.log('[Unconfirmed Fragment + Direct Auto-Align]', unconfirmedResult);
    assert.equal(unconfirmedResult.forms.length, 1);
    assert.equal(unconfirmedResult.forms[0].fragmentStart, '60');
    assert.equal(unconfirmedResult.forms[0].fragmentEnd, '90');
    assert.ok(unconfirmedResult.telemetry.includes('/ 30.00s'), `Duration must auto-lock to 30.00s, got ${unconfirmedResult.telemetry}`);
    assert.ok(Math.abs(unconfirmedResult.audioTime - 60) < 0.5, `Audio must seek to 60s, got ${unconfirmedResult.audioTime}`);
    if (hasSay) {
      const st = parseFloat(unconfirmedResult.row0Start);
      assert.ok(st >= 1.2 && st <= 3.5, `Expected ~2.0s relative start in [60..90], got ${st}`);
    }

    // 8. REVERSE ORDER: Paste fragment lyrics FIRST -> upload full 90s audio -> select 1:00..1:30 -> click Confirmar Fragmento!
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.click('#btn-load-demo');
    await page.waitForFunction(
      () =>
        document.getElementById('lyrics-input')?.value?.includes('terminal') &&
        document.getElementById('audio-name')?.textContent === 'neon-syntax-demo.mp3' &&
        document.getElementById('audio-stats')?.textContent?.includes('beats detectados'),
      { timeout: 15000 }
    );
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.evaluate((txt) => {
      const el = document.getElementById('lyrics-input');
      el.value = txt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, customLyrics);
    await new Promise((r) => setTimeout(r, 250));

    await page.click('.tab-btn[data-tab="tab-audio"]');
    await page.$eval('#audio-file-input', (el) => { el.value = ''; });
    await page.evaluate(() => { window.__capturedAlignForms = []; });
    await fileInput.uploadFile(rawWav);
    await page.waitForFunction(
      () =>
        document.getElementById('audio-name')?.textContent?.includes('frag_voice_test') &&
        document.getElementById('audio-stats')?.textContent?.includes('90.0s') &&
        document.getElementById('frag-available-label')?.textContent?.includes('1:30'),
      { timeout: 15000 }
    );
    // Upload must NOT trigger premature full-song alignment!
    await new Promise((r) => setTimeout(r, 200));
    const formsOnUpload = await page.evaluate(() => window.__capturedAlignForms.length);
    assert.equal(formsOnUpload, 0, 'Upload must NOT run full-audio alignment prematurely');

    await page.click('.tab-btn[data-tab="tab-search"]');
    await page.$eval('#frag-start', (el) => {
      el.value = '1:00';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.$eval('#frag-end', (el) => {
      el.value = '1:30';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#btn-apply-fragment');
    await page.waitForFunction(
      () => {
        const badge = document.getElementById('sync-match-badge')?.textContent || '';
        return badge !== '...' && badge !== 'Pendiente' && window.__capturedAlignForms.length === 1;
      },
      { timeout: 60000 }
    );

    const confirmAfterPaste = await page.evaluate(() => ({
      telemetry: document.getElementById('telemetry-time').textContent,
      row0: document.querySelector('#sync-list .sync-row .sync-lyric')?.textContent,
      row0Start: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value,
      audioTime: document.getElementById('preview-audio').currentTime,
      audioFileName: window.__capturedAlignForms[0]?.audioFileName
    }));
    console.log('[Paste First -> Upload -> Confirm Fragment 1:00-1:30]', confirmAfterPaste);
    assert.ok(confirmAfterPaste.telemetry.includes('/ 30.00s'));
    assert.ok(confirmAfterPaste.row0?.includes('Midnight shadows'));
    if (hasSay) {
      const st = parseFloat(confirmAfterPaste.row0Start);
      assert.ok(st >= 1.2 && st <= 3.5, `Expected ~2.0s relative start in [60..90], got ${st}`);
    }

    // 9. Even AFTER full-song alignment already ran in the background, pressing Auto-Align
    //    with a selected sub-fragment (e.g. 0:00..0:30 default OR 1:00..1:30) MUST align ONLY that fragment!
    await page.click('.tab-btn[data-tab="tab-sync"]');
    await page.evaluate(() => { window.__capturedAlignForms = []; });
    await page.click('#btn-auto-align');
    await page.waitForFunction(
      () => {
        const badge = document.getElementById('sync-match-badge')?.textContent || '';
        return badge !== '...' && window.__capturedAlignForms.length === 1;
      },
      { timeout: 60000 }
    );
    const reAlignedFrag = await page.evaluate(() => ({
      forms: window.__capturedAlignForms,
      telemetry: document.getElementById('telemetry-time').textContent,
      row0Start: document.querySelector('#sync-list .sync-row [data-field="start"]')?.value
    }));
    console.log('[Re-AutoAlign With Existing globalAlignments & Selected Fragment]', reAlignedFrag);
    assert.equal(reAlignedFrag.forms.length, 1);
    assert.equal(reAlignedFrag.forms[0].fragmentStart, '60');
    assert.equal(reAlignedFrag.forms[0].fragmentEnd, '90');
    assert.ok(reAlignedFrag.telemetry.includes('/ 30.00s'));
    if (hasSay) {
      const st = parseFloat(reAlignedFrag.row0Start);
      assert.ok(st >= 1.2 && st <= 3.5, `Expected ~2.0s relative start inside fragment, got ${st}`);
    }

    // 10. Default 0:00 -> 0:30 visible green box after upload -> paste lyrics -> Auto-Align MUST sync 0..30, NOT full 90s!
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.click('#btn-load-demo');
    await page.waitForFunction(
      () =>
        document.getElementById('lyrics-input')?.value?.includes('terminal') &&
        document.getElementById('audio-name')?.textContent === 'neon-syntax-demo.mp3' &&
        document.getElementById('audio-stats')?.textContent?.includes('beats detectados'),
      { timeout: 15000 }
    );
    await page.click('.tab-btn[data-tab="tab-audio"]');
    await page.$eval('#audio-file-input', (el) => { el.value = ''; });
    await fileInput.uploadFile(rawWav);
    await page.waitForFunction(
      () =>
        document.getElementById('audio-name')?.textContent?.includes('frag_voice_test') &&
        document.getElementById('audio-stats')?.textContent?.includes('90.0s') &&
        document.getElementById('frag-available-label')?.textContent?.includes('1:30'),
      { timeout: 15000 }
    );
    await page.click('.tab-btn[data-tab="tab-lyrics"]');
    await page.evaluate((txt) => {
      const el = document.getElementById('lyrics-input');
      el.value = txt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, customLyrics);
    await new Promise((r) => setTimeout(r, 250));
    await page.click('.tab-btn[data-tab="tab-sync"]');
    await page.evaluate(() => { window.__capturedAlignForms = []; });
    await page.click('#btn-auto-align');
    await page.waitForFunction(
      () => {
        const badge = document.getElementById('sync-match-badge')?.textContent || '';
        return badge !== '...' && badge !== 'Pendiente' && window.__capturedAlignForms.length === 1;
      },
      { timeout: 60000 }
    );
    const default30Result = await page.evaluate(() => ({
      forms: window.__capturedAlignForms,
      telemetry: document.getElementById('telemetry-time').textContent
    }));
    console.log('[Default 0:00-0:30 Visible Box + Direct Auto-Align]', default30Result);
    assert.equal(default30Result.forms[0].fragmentStart, '0');
    assert.equal(default30Result.forms[0].fragmentEnd, '30');
    assert.equal(default30Result.forms[0].clientSlicedFragment, 'true');
    assert.equal(default30Result.forms[0].audioFileName, 'fragment.wav');
    assert.ok(default30Result.telemetry.includes('/ 30.00s'));

    console.log('\nALL MANUAL LYRICS & REAL WHISPER FRAGMENT SYNC TESTS PASSED!');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
