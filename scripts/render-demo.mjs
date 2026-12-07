import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createApp } from '../server.js';
import { renderVideoToMp4 } from '../renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function main() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Server listening on ${baseUrl}`);

  let browser;
  try {
    // Step 1: Use the real frontend modules to analyze demo audio and compile demo lyrics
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

    const payload = await page.evaluate(async () => {
      const { transformLyricsToCode, buildCodeTimeline } = await import('/js/lyric-transformer.js');
      const { analyzeAudioArrayBuffer } = await import('/js/audio-analyzer.js');
      const { COLOR_PRESETS } = await import('/js/code-renderer.js');

      const [lyricsRes, audioRes] = await Promise.all([
        fetch('/demo/demo-lyrics.txt'),
        fetch('/demo/neon-syntax-demo.mp3')
      ]);

      const lyricsText = await lyricsRes.text();
      const audioBuf = await audioRes.arrayBuffer();
      const audioAnalysis = await analyzeAudioArrayBuffer(audioBuf, 30);
      const compiled = transformLyricsToCode(lyricsText);
      const timeline = buildCodeTimeline(compiled, audioAnalysis.duration, audioAnalysis, {
        typingSpeedMultiplier: 1.0
      });

      return {
        fps: 30,
        timeline,
        audioAnalysis,
        palette: COLOR_PRESETS.neonMatrix,
        config: {
          bloomStrength: 0.58,
          crtIntensity: 0.42,
          dofAmount: 0.35,
          cameraIntensity: 1.0
        },
        codeTextPreview: compiled.codeText
      };
    });

    await browser.close();
    browser = null;

    console.log('--- Compiled Demo Source Code ---');
    console.log(payload.codeTextPreview);
    console.log('---------------------------------');
    console.log(
      `Audio duration: ${payload.audioAnalysis.duration.toFixed(2)}s | Beats detected: ${payload.audioAnalysis.beats.length} | Lines: ${payload.timeline.lines.length}`
    );

    const outputPath = path.join(ROOT, 'outputs', 'demo-lyrics-as-code-1080x1920.mp4');
    const audioPath = path.join(ROOT, 'public', 'demo', 'neon-syntax-demo.mp3');

    const result = await renderVideoToMp4({
      serverBaseUrl: baseUrl,
      payload,
      audioPath,
      outputPath,
      onProgress: (p) => {
        if (p.status === 'rendering' && p.frame % 60 === 0) {
          console.log(`Rendering frame ${p.frame} / ${p.totalFrames}`);
        } else if (p.status === 'encoding') {
          console.log('Encoding final H.264 MP4...');
        }
      }
    });

    console.log(`Render complete: ${result.outputPath} (${result.totalFrames} frames in ${result.elapsedSec}s)`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
