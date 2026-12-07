import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';
import { transformLyricsToCode, tokenizeEditedCode, buildCodeTimeline } from '../public/js/lyric-transformer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function testFluidWordAndCharTiming() {
  const lyrics = [
    '[Chorus]',
    'Hold on forever tonight',
    'Run fast into the neon light'
  ].join('\n');

  const compiled = transformLyricsToCode(lyrics);
  const alignments = [
    {
      lyricIndex: 1,
      sourceLyric: 'Hold on forever tonight',
      startTime: 2.0,
      endTime: 6.4,
      status: 'aligned',
      words: [
        { word: 'Hold', start: 2.0, end: 2.4, matched: true },
        { word: 'on', start: 2.45, end: 2.7, matched: true },
        // Long inter-word pause (2.7 -> 3.5) + prolonged word "forever" (3.5 -> 5.5)
        { word: 'forever', start: 3.5, end: 5.5, matched: true },
        { word: 'tonight', start: 5.65, end: 6.4, matched: true }
      ]
    },
    {
      lyricIndex: 2,
      sourceLyric: 'Run fast into the neon light',
      startTime: 6.8,
      endTime: 8.2,
      status: 'aligned',
      words: [
        // Rapid burst of words (adapts typing speed automatically)
        { word: 'Run', start: 6.8, end: 7.0, matched: true },
        { word: 'fast', start: 7.02, end: 7.22, matched: true },
        { word: 'into', start: 7.24, end: 7.45, matched: true },
        { word: 'the', start: 7.47, end: 7.62, matched: true },
        { word: 'neon', start: 7.64, end: 7.9, matched: true },
        { word: 'light', start: 7.92, end: 8.2, matched: true }
      ]
    }
  ];

  const tl = buildCodeTimeline(compiled, 12.0, null, {
    typingSpeedMultiplier: 1.0,
    lineAlignments: alignments
  });

  const lyric1 = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 1);
  assert.ok(lyric1, 'First lyric line should exist');
  assert.ok(lyric1.charTimes.length > 0 && lyric1.charStartTimes.length === lyric1.charTimes.length);

  // Check strict monotonicity of charStartTimes & charTimes (no bulk simultaneous pops)
  for (let i = 1; i < lyric1.charTimes.length; i++) {
    assert.ok(
      lyric1.charTimes[i] > lyric1.charTimes[i - 1],
      `charTimes must strictly advance (${lyric1.charTimes[i - 1]} -> ${lyric1.charTimes[i]})`
    );
  }

  // Verify prolonged word "forever" [3.5..5.5] spans progressively across its real interval
  const visible1 = lyric1.text.slice(lyric1.leadingSpaces);
  const fIdx = visible1.toLowerCase().indexOf('forever');
  assert.ok(fIdx >= 0, `Expected "forever" in "${visible1}"`);
  assert.ok(
    lyric1.charStartTimes[fIdx] >= 3.499,
    `Word "forever" must not start revealing before 3.50s (got ${lyric1.charStartTimes[fIdx]})`
  );
  const fEndIdx = fIdx + 'forever'.length - 1;
  const fSpan = lyric1.charTimes[fEndIdx] - lyric1.charStartTimes[fIdx];
  assert.ok(fSpan >= 1.7, `Prolonged word "forever" (2.0s) should animate across its span, got ${fSpan.toFixed(2)}s`);

  // Verify rapid line ("Run fast...") finishes tightly at 8.2s without lagging behind
  const lyric2 = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 2);
  assert.ok(lyric2.endTime <= 8.4, `Rapid line should stay locked near 8.2s (got ${lyric2.endTime})`);
  assert.ok(lyric2.startTime >= 6.8, `Rapid line must not start ahead of 6.8s (got ${lyric2.startTime})`);

  console.log('[Unit] Fluid per-word progressive char timings PASSED');
}

function testNoisyWhisperRegularization() {
  const lyrics = [
    '[Verse 1]',
    'Walking through the neon rain',
    'Waiting for the morning sun'
  ].join('\n');
  const compiled = transformLyricsToCode(lyrics);
  const alignments = [
    {
      lyricIndex: 1,
      sourceLyric: 'Walking through the neon rain',
      startTime: 2.0,
      endTime: 5.2,
      status: 'aligned',
      words: [
        // Typical Whisper DTW artifact: tiny 40ms spike + 650ms gap inside a single continuous phrase
        { word: 'Walking', start: 2.0, end: 2.04, matched: true },
        { word: 'through', start: 2.69, end: 2.75, matched: true },
        { word: 'the', start: 3.30, end: 3.35, matched: true },
        { word: 'neon', start: 3.90, end: 4.10, matched: true },
        { word: 'rain', start: 4.50, end: 5.20, matched: true }
      ]
    },
    {
      lyricIndex: 2,
      sourceLyric: 'Waiting for the morning sun',
      startTime: 6.4,
      endTime: 9.0,
      status: 'aligned',
      words: [
        { word: 'Waiting', start: 6.4, end: 6.9, matched: true },
        { word: 'for', start: 6.95, end: 7.2, matched: true },
        // Genuine vocal pause >= 0.72s (0.9s breath) should still be preserved
        { word: 'the', start: 8.1, end: 8.3, matched: true },
        { word: 'morning', start: 8.35, end: 8.7, matched: true },
        { word: 'sun', start: 8.72, end: 9.0, matched: true }
      ]
    }
  ];

  const tl = buildCodeTimeline(compiled, 12.0, null, {
    typingSpeedMultiplier: 1.0,
    lineAlignments: alignments
  });

  const line1 = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 1);
  assert.ok(line1, 'Regularized lyric line 1 should exist');
  const vis1 = line1.text.slice(line1.leadingSpaces);
  const walkIdx = vis1.toLowerCase().indexOf('walking');
  const walkEndIdx = walkIdx + 'walking'.length - 1;
  const walkDur = line1.charTimes[walkEndIdx] - line1.charStartTimes[walkIdx];
  assert.ok(walkDur >= 0.14, `Noisy 40ms word spike should be regularized (>=0.14s), got ${walkDur.toFixed(3)}s`);

  // Ensure inter-character stalls inside continuous run don't freeze cursor for >0.45s
  let maxCharGap = 0;
  for (let i = 1; i < line1.charTimes.length; i++) {
    const gap = line1.charStartTimes[i] - line1.charTimes[i - 1];
    if (gap > maxCharGap) maxCharGap = gap;
  }
  assert.ok(maxCharGap <= 0.45, `Continuous run should not stall cursor >0.45s (got ${maxCharGap.toFixed(3)}s)`);

  // Ensure genuine >=0.72s vocal pause in line 2 still delays "the" properly
  const line2 = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 2);
  const vis2 = line2.text.slice(line2.leadingSpaces);
  const theIdx = vis2.toLowerCase().indexOf('the');
  assert.ok(
    line2.charStartTimes[theIdx] >= 7.8,
    `Genuine 0.9s breath pause before "the" should stay preserved (got ${line2.charStartTimes[theIdx].toFixed(2)}s)`
  );

  console.log('[Unit] Noisy Whisper word timing regularization PASSED');
}

function testVowelAudioEnergyAndConnectorLeadIns() {
  const lyrics = [
    '[Chorus]',
    'Hold forever tonight'
  ].join('\n');
  const compiled = transformLyricsToCode(lyrics);

  // Build synthetic 30fps audioAnalysis with strong vocal swell across 3.4s..4.2s ("forever")
  const fps = 30;
  const frames = new Array(8 * fps).fill(null).map((_, idx) => {
    const t = idx / fps;
    const swell = Math.exp(-Math.pow((t - 4.0) / 0.35, 2));
    return {
      rms: 0.14 + 0.65 * swell,
      mid: 0.12 + 0.72 * swell,
      bass: 0.1,
      high: 0.1,
      pulse: swell > 0.7 ? 1 : 0,
      energy: 0.14 + 0.65 * swell
    };
  });

  const alignments = [
    {
      lyricIndex: 1,
      sourceLyric: 'Hold forever tonight',
      startTime: 2.0,
      endTime: 5.5,
      status: 'aligned',
      words: [
        { word: 'Hold', start: 2.0, end: 2.45, matched: true },
        // Real breath pause (>=0.72s: 2.45 -> 3.25) before held word "forever" (3.25 -> 4.80)
        { word: 'forever', start: 3.25, end: 4.80, matched: true },
        { word: 'tonight', start: 4.86, end: 5.50, matched: true }
      ]
    }
  ];

  const tl = buildCodeTimeline(compiled, 8.0, { fps, frames }, {
    typingSpeedMultiplier: 1.0,
    lineAlignments: alignments
  });

  const lyric = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 1);
  assert.ok(lyric, 'Lyric line must exist');
  const vis = lyric.text.slice(lyric.leadingSpaces);
  const fIdx = vis.toLowerCase().indexOf('forever');
  assert.ok(fIdx >= 0, `Expected "forever" in "${vis}"`);

  // Check vowel + vocal-energy dwell: 'e' at sustained peak lasts longer than onset consonant 'f'
  const durF = lyric.charTimes[fIdx] - lyric.charStartTimes[fIdx];
  const durE1 = lyric.charTimes[fIdx + 3] - lyric.charStartTimes[fIdx + 3];
  assert.ok(
    durE1 > durF * 1.35,
    `Sustained vowel 'e' (${durE1.toFixed(3)}s) should dwell meaningfully longer than crisp consonant 'f' (${durF.toFixed(3)}s)`
  );

  // Check connector lead-in: never reveals "forever" before 3.25s, and precedes cleanly into 3.25s
  assert.ok(lyric.charStartTimes[fIdx] >= 3.249, `Word "forever" must not appear early (${lyric.charStartTimes[fIdx]})`);
  const holdIdx = vis.toLowerCase().indexOf('hold');
  const holdEndIdx = holdIdx + 'hold'.length - 1;
  if (fIdx > holdEndIdx + 1) {
    const connStart = lyric.charStartTimes[fIdx - 1];
    assert.ok(
      connStart >= 3.00 && connStart <= 3.251,
      `Opening connector before "forever" should lead briskly ahead of 3.25s (got ${connStart.toFixed(3)}s)`
    );
  }

  console.log('[Unit] Vocal/vowel cadence, audio RMS dwell & connector lead-in PASSED');
}

function testBoundarySafeWordMatching() {
  // Ensures short words ("Si", "Y") never falsely match inside identifiers ("elSilencio", "noHay")
  const lyrics = [
    '[Verse 1]',
    'Si el silencio cae hoy',
    'Y cuando miras atrás no hay nadie'
  ].join('\n');
  const compiled = transformLyricsToCode(lyrics);
  const alignments = [
    {
      lyricIndex: 1,
      sourceLyric: 'Si el silencio cae hoy',
      startTime: 2.0,
      endTime: 4.5,
      status: 'aligned',
      words: [
        { word: 'Si', start: 2.0, end: 2.15, matched: true },
        { word: 'el', start: 2.18, end: 2.30, matched: true },
        { word: 'silencio', start: 2.35, end: 3.35, matched: true },
        { word: 'cae', start: 3.40, end: 3.90, matched: true },
        { word: 'hoy', start: 3.95, end: 4.50, matched: true }
      ]
    },
    {
      lyricIndex: 2,
      sourceLyric: 'Y cuando miras atrás no hay nadie',
      startTime: 4.8,
      endTime: 8.0,
      status: 'aligned',
      words: [
        { word: 'Y', start: 4.8, end: 4.92, matched: true },
        { word: 'cuando', start: 4.96, end: 5.45, matched: true },
        { word: 'miras', start: 5.50, end: 6.00, matched: true },
        { word: 'atrás', start: 6.05, end: 6.65, matched: true },
        { word: 'no', start: 6.70, end: 6.90, matched: true },
        { word: 'hay', start: 6.95, end: 7.20, matched: true },
        { word: 'nadie', start: 7.25, end: 8.00, matched: true }
      ]
    }
  ];

  const tl = buildCodeTimeline(compiled, 10.0, null, { lineAlignments: alignments });
  for (const idx of [1, 2]) {
    const ln = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === idx);
    assert.ok(ln, `Line ${idx} must exist`);
    let maxGap = 0;
    for (let c = 1; c < ln.charTimes.length; c++) {
      const gap = ln.charStartTimes[c] - ln.charTimes[c - 1];
      assert.ok(gap >= -1e-6, `Line ${idx} char timing must stay monotonic`);
      if (gap > maxGap) maxGap = gap;
    }
    assert.ok(maxGap <= 0.25, `Line ${idx} must not freeze mid-line from word mis-match (maxGap=${maxGap.toFixed(3)}s)`);
  }

  console.log('[Unit] Boundary-safe word matching (ES/EN short tokens) PASSED');
}

function testJapaneseAnimeOpeningSupport() {
  const jaLyrics = [
    '[Chorus]',
    '残酷な天使のテーゼ',
    '教えて 教えてよ その仕組みを',
    '夜に駆ける dream'
  ].join('\n');

  const compiled = transformLyricsToCode(jaLyrics);
  assert.ok(!compiled.codeText.includes('signal'), `Japanese Kanji must never collapse into fallback "signal":\n${compiled.codeText}`);
  assert.ok(compiled.codeText.includes('残酷'), 'Compiled code must preserve Kanji "残酷"');
  assert.ok(compiled.codeText.includes('天使'), 'Compiled code must preserve Kanji "天使"');
  assert.ok(compiled.codeText.includes('テーゼ'), 'Compiled code must preserve Katakana "テーゼ"');

  // Verify manually edited/re-tokenized Japanese code still gets variable/function syntax highlighting
  const reTok = tokenizeEditedCode(compiled.codeText);
  const firstLyricTokens = reTok.lines.find((l) => l.role === 'lyric')?.tokens || [];
  assert.ok(
    firstLyricTokens.some((t) => (t.type === 'variable' || t.type === 'function') && /[\u3040-\u9fff]/.test(t.text)),
    'Japanese identifiers/methods must receive syntax highlighting colors instead of fallback punctuation'
  );

  const tl = buildCodeTimeline(compiled, 10.0, null, {
    lineAlignments: [
      {
        lyricIndex: 1,
        sourceLyric: '残酷な天使のテーゼ',
        startTime: 1.0,
        endTime: 3.8,
        status: 'aligned',
        words: [
          { word: '残酷な', start: 1.0, end: 1.85, matched: true },
          { word: '天使の', start: 1.9, end: 2.8, matched: true },
          { word: 'テーゼ', start: 2.85, end: 3.8, matched: true }
        ]
      }
    ]
  });

  const l1 = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 1);
  assert.ok(l1, 'Japanese synced lyric line 1 must exist');
  const vis = l1.text.slice(l1.leadingSpaces);
  const tenshiIdx = vis.indexOf('天使');
  assert.ok(tenshiIdx >= 0, `Expected "天使" in "${vis}"`);
  assert.ok(
    l1.charStartTimes[tenshiIdx] >= 1.75 && l1.charStartTimes[tenshiIdx] <= 2.15,
    `Japanese word "天使" should align tightly near 1.90s (got ${l1.charStartTimes[tenshiIdx].toFixed(2)}s)`
  );

  console.log('[Unit] Japanese Kanji/Kana & Anime Opening support PASSED:', compiled.lines.filter((l) => l.role === 'lyric').map((l) => l.text));
}

async function testCameraStylesAndUiE2E() {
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
      protocolTimeout: 120000,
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

    // 1. Test Studio UI Selector + Export payload wiring
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    let capturedRenderPayload = null;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().endsWith('/api/render') && req.method() === 'POST') {
        const post = req.postData() || '';
        const match = post.match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/);
        if (match) capturedRenderPayload = JSON.parse(match[1]);
        req.respond({
          status: 500,
          contentType: 'text/plain',
          body: 'mock-intercepted-ok'
        });
        return;
      }
      req.continue();
    });

    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelectorAll('#animation-style-cards .anim-style-card').length === 2);

    // Check default is classic_director and switch to dynamic_follow from Tab 4
    await page.click('.tab-btn[data-tab="tab-audio"]');
    const defaultStyle = await page.$eval('#cfg-animation-style', (el) => el.value);
    assert.equal(defaultStyle, 'classic_director');

    await page.click('.anim-style-card[data-style-id="dynamic_follow"]');
    const syncedExportVal = await page.$eval('#export-animation-style', (el) => el.value);
    assert.equal(syncedExportVal, 'dynamic_follow', 'Export selector must stay synced with Style tab');

    // Verify smooth C1 line scroll continuity & camera behavior in browser context
    const smoothCheck = await page.evaluate(async () => {
      const { CodeCanvasRenderer, COLOR_PRESETS, computeContinuousLinePosition, computeScrollAndActiveY } = await import('/js/code-renderer.js');
      const { SceneEngine } = await import('/js/scene-engine.js');
      const { transformLyricsToCode, buildCodeTimeline } = await import('/js/lyric-transformer.js');

      const compiled = transformLyricsToCode(
        '[Chorus]\nFirst line here now\nSecond line comes next\nThird line closes block\n\nFourth line new stanza'
      );
      const tl = buildCodeTimeline(compiled, 18.0, null, {
        lineAlignments: [
          { lyricIndex: 1, sourceLyric: 'First line here now', startTime: 2.0, endTime: 4.0, words: [] },
          { lyricIndex: 2, sourceLyric: 'Second line comes next', startTime: 4.5, endTime: 6.5, words: [] },
          { lyricIndex: 3, sourceLyric: 'Third line closes block', startTime: 7.0, endTime: 9.0, words: [] },
          { lyricIndex: 4, sourceLyric: 'Fourth line new stanza', startTime: 12.0, endTime: 14.5, words: [] }
        ]
      });

      // Verify C1 scroll continuity across entire timeline (no 0.75-line jumps!)
      let maxJump = 0;
      let prevPos = computeContinuousLinePosition(tl.lines, 0);
      for (let t = 0.02; t <= 16.0; t += 0.02) {
        const p = computeContinuousLinePosition(tl.lines, t);
        const diff = p - prevPos;
        assert(diff >= -1e-6);
        if (diff > maxJump) maxJump = diff;
        prevPos = p;
      }

      // Test SceneEngine dynamic_follow camera progression directly on offscreen canvas
      const off = document.createElement('canvas');
      off.width = 540;
      off.height = 960;
      const eng = new SceneEngine(off, { width: 540, height: 960, pixelRatio: 1 });
      eng.setConfig({ animationStyle: 'dynamic_follow', cameraIntensity: 1.0 });

      eng.renderFrameAt(tl, 0.0, { rms: 0.1, pulse: 0, energy: 0.1 });
      const zStart = eng.camera.position.z;

      eng.renderFrameAt(tl, 0.8, { rms: 0.1, pulse: 0, energy: 0.1 });
      const zStandby = eng.camera.position.z;

      eng.renderFrameAt(tl, 4.65, { rms: 0.28, pulse: 0.1, energy: 0.35 });
      const xLeft = eng.camera.position.x;

      eng.renderFrameAt(tl, 5.2, { rms: 0.3, pulse: 0.1, energy: 0.4 });
      const zActive = eng.camera.position.z;
      const focusTightActive = eng.crtPass.uniforms.uFocusTightness.value;

      eng.renderFrameAt(tl, 6.45, { rms: 0.32, pulse: 0.12, energy: 0.45 });
      const xRight = eng.camera.position.x;

      // After block close at ~9.2s (pause 9.2 -> 12.0), camera pulls back mid-song to frame block closure
      eng.renderFrameAt(tl, 10.3, { rms: 0.1, pulse: 0, energy: 0.2 });
      const zBlockOut = eng.camera.position.z;

      // After final lyric completes (14.5s -> 18.0s outro), camera returns to full establishing wide overview
      eng.renderFrameAt(tl, 17.6, { rms: 0.08, pulse: 0, energy: 0.1 });
      const zOutro = eng.camera.position.z;
      const focusTightOutro = eng.crtPass.uniforms.uFocusTightness.value;

      // Verify vertical scrolling already animates cleanly on very first line transitions (lines 0->2)
      const earlyScroll = computeScrollAndActiveY(tl.lines, 4.65).scrollLine;

      // Verify 2x HiDPI code texture backing & HDR MSAA composer target
      const codeTexWidth = eng.codeRenderer.canvas.width;
      const codeTexHeight = eng.codeRenderer.canvas.height;
      const rtSamples = eng.composer?.renderTarget1?.samples ?? 0;

      // Determinism: re-render t=5.2s out of order and verify exact match
      eng.renderFrameAt(tl, 5.2, { rms: 0.3, pulse: 0.1, energy: 0.4 });
      const zActiveRepeat = eng.camera.position.z;

      eng.dispose();

      // Test CodeCanvasRenderer smooth sub-char cursor glide & 60fps monotonic progression (never moves backward!)
      const codeRenderer = new CodeCanvasRenderer(1280, 1920);
      const targetLine = tl.lines.find((l) => l.role === 'lyric' && l.lineIndex === 2);
      const cIdx = Math.min(4, targetLine.charTimes.length - 1);
      const tCharStart = targetLine.charStartTimes[cIdx];
      const tCharEnd = targetLine.charTimes[cIdx];
      const r0 = codeRenderer.render(tl, tCharStart + (tCharEnd - tCharStart) * 0.15, COLOR_PRESETS.neonMatrix, { rms: 0.3, pulse: 0.1 });
      const r1 = codeRenderer.render(tl, tCharStart + (tCharEnd - tCharStart) * 0.75, COLOR_PRESETS.neonMatrix, { rms: 0.3, pulse: 0.1 });
      const r2 = codeRenderer.render(tl, tCharEnd + 0.035, COLOR_PRESETS.neonMatrix, { rms: 0.3, pulse: 0.1 });
      const subCharCursorGlide = r2.cursorNormX >= r1.cursorNormX && r1.cursorNormX > r0.cursorNormX;

      let canvasBackwardsCount = 0;
      let prevLineIdx = -1;
      let prevCurX = -1;
      for (let t = 2.0; t <= 9.2; t += 1 / 60) {
        const st = codeRenderer.render(tl, t, COLOR_PRESETS.neonMatrix, { rms: 0.3, pulse: 0 });
        if (st.activeIndex === prevLineIdx && st.cursorNormX < prevCurX - 1e-4) {
          canvasBackwardsCount++;
        }
        prevLineIdx = st.activeIndex;
        prevCurX = st.cursorNormX;
      }

      // Test CJK/Japanese Kanji canvas rendering & cursor progression at 60fps
      const jaComp = transformLyricsToCode('残酷な天使のテーゼ');
      const jaTl = buildCodeTimeline(jaComp, 4.0, null, {});
      let jaBackwards = 0;
      let jaPrevL = -1;
      let jaPrevX = -1;
      for (let t = 0.0; t <= 3.5; t += 1 / 60) {
        const st = codeRenderer.render(jaTl, t, COLOR_PRESETS.neonMatrix, { rms: 0.3, pulse: 0 });
        if (st.activeIndex === jaPrevL && st.cursorNormX < jaPrevX - 1e-4) {
          jaBackwards++;
        }
        jaPrevL = st.activeIndex;
        jaPrevX = st.cursorNormX;
      }
      assert(jaBackwards === 0);

      return {
        maxJump,
        earlyScroll,
        zStart,
        zStandby,
        zActive,
        xLeft,
        xRight,
        zBlockOut,
        zOutro,
        zActiveRepeat,
        focusTightActive,
        focusTightOutro,
        codeTexWidth,
        codeTexHeight,
        rtSamples,
        subCharCursorGlide,
        canvasBackwardsCount
      };

      function assert(cond) {
        if (!cond) throw new Error('Scroll position decreased unexpectedly');
      }
    });

    console.log('[Smooth Scroll & Dynamic Camera Metrics]', smoothCheck);
    assert.ok(smoothCheck.maxJump < 0.2, `Scroll line jump must be smooth (<0.20), got ${smoothCheck.maxJump}`);
    assert.ok(smoothCheck.earlyScroll >= 0.8, `Early lines must animate vertically smoothly (got ${smoothCheck.earlyScroll.toFixed(2)})`);
    assert.ok(smoothCheck.subCharCursorGlide, 'Cursor must glide smoothly across partial glyphs and settling tails');
    assert.equal(smoothCheck.canvasBackwardsCount, 0, 'Cursor X on canvas must NEVER jump backwards mid-line');
    assert.ok(smoothCheck.zStandby >= 7.0, `Camera must stay in wide standby while waiting for singing (got ${smoothCheck.zStandby.toFixed(2)})`);
    assert.ok(smoothCheck.zStart > smoothCheck.zActive + 3.0, `Dynamic camera must dolly deeply into single-line macro (${smoothCheck.zStart.toFixed(2)} -> ${smoothCheck.zActive.toFixed(2)})`);
    assert.ok(smoothCheck.zActive <= 2.9, `Dynamic camera close follow should frame 1 active line closely (<=2.9, got ${smoothCheck.zActive.toFixed(2)})`);
    assert.ok(smoothCheck.focusTightActive >= 2.2, `Optical DOF must lock tightly around single active line (${smoothCheck.focusTightActive.toFixed(2)})`);
    assert.ok(smoothCheck.xRight > smoothCheck.xLeft + 0.08, `Dynamic camera must track left-to-right cursor (${smoothCheck.xLeft.toFixed(3)} -> ${smoothCheck.xRight.toFixed(3)})`);
    assert.ok(smoothCheck.zBlockOut > smoothCheck.zActive + 0.5, `Dynamic camera must pull back briefly on block close (${smoothCheck.zActive.toFixed(2)} -> ${smoothCheck.zBlockOut.toFixed(2)})`);
    assert.ok(smoothCheck.zOutro >= 6.8 && smoothCheck.focusTightOutro < 1.3, `Camera must return to full wide overview at lyric end (zOutro=${smoothCheck.zOutro.toFixed(2)}, tight=${smoothCheck.focusTightOutro.toFixed(2)})`);
    assert.equal(smoothCheck.codeTexWidth, 2560, 'Code texture should render at 2x HiDPI (2560x3840)');
    assert.equal(smoothCheck.codeTexHeight, 3840, 'Code texture height should be 3840');
    assert.ok(Math.abs(smoothCheck.zActive - smoothCheck.zActiveRepeat) < 1e-6, 'Dynamic camera must be strictly deterministic in t');

    // Verify Tab 5 Export sends selected animationStyle + selected quality preset in payload
    await page.click('.tab-btn[data-tab="tab-export"]');
    await page.select('#export-quality', 'qhd_60');
    const specRes = await page.$eval('#spec-resolution', (el) => el.textContent);
    const specFps = await page.$eval('#spec-fps', (el) => el.textContent);
    assert.ok(specRes.includes('1440 × 2560'), `Spec resolution must update to 1440x2560 (got ${specRes})`);
    assert.ok(specFps.includes('60 FPS'), `Spec fps must update to 60 FPS (got ${specFps})`);

    await page.click('#btn-render-mp4');
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(capturedRenderPayload, 'Export payload should have been submitted');
    assert.equal(
      capturedRenderPayload.config?.animationStyle,
      'dynamic_follow',
      'Export payload must carry selected animationStyle'
    );
    assert.equal(capturedRenderPayload.width, 1440, 'Export payload width must reflect selected quality');
    assert.equal(capturedRenderPayload.height, 2560, 'Export payload height must reflect selected quality');
    assert.equal(capturedRenderPayload.fps, 60, 'Export payload fps must reflect selected quality');
    assert.equal(capturedRenderPayload.audioBitrate, '320k', 'Export payload audioBitrate must be 320k');

    console.log('\nALL FLUID SYNC & CAMERA ANIMATION TESTS PASSED!');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

testFluidWordAndCharTiming();
testNoisyWhisperRegularization();
testVowelAudioEnergyAndConnectorLeadIns();
testBoundarySafeWordMatching();
testJapaneseAnimeOpeningSupport();
await testCameraStylesAndUiE2E();
