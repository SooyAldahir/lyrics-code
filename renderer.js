import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function renderVideoToMp4({
  serverBaseUrl,
  payload,
  audioPath,
  outputPath,
  onProgress
}) {
  const startTimeMs = Date.now();
  const fps = Math.max(24, Math.min(60, Math.round(Number(payload.fps) || 30)));
  const width = Math.max(540, Math.min(2160, Math.round(Number(payload.width) || 1080)));
  const height = Math.max(960, Math.min(3840, Math.round(Number(payload.height) || 1920)));
  const crf = Math.max(10, Math.min(24, Math.round(Number(payload.crf) || 12)));
  const x264Preset = ['fast', 'medium', 'slow', 'veryslow'].includes(payload.x264Preset) ? payload.x264Preset : 'slow';
  const audioBitrate = ['192k', '256k', '320k'].includes(payload.audioBitrate) ? payload.audioBitrate : '320k';
  const duration = payload.timeline?.duration || 28;
  const totalFrames = Math.max(1, Math.round(duration * fps));

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const launchArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=metal',
    `--window-size=${width},${height}`
  ];

  const executablePath = fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined;
  const browser = await puppeteer.launch({
    executablePath,
    headless: 'new',
    protocolTimeout: 600000,
    args: launchArgs
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });

    page.on('pageerror', (err) => {
      console.error('[render.html pageerror]', err);
    });

    await page.goto(`${serverBaseUrl}/render.html`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => window.__renderReady === true, { timeout: 15000 });
    await page.evaluate((data) => window.__initRenderScene(data), { ...payload, width, height, fps });

    // Spawn FFmpeg pipeline (lossless PNG frames -> H.264 High Profile yuv420p MP4 + AAC 48kHz audio)
    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      '-r', String(fps),
      '-i', 'pipe:0',
      '-i', audioPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-preset', x264Preset,
      '-crf', String(crf),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', audioBitrate,
      '-ar', '48000',
      '-movflags', '+faststart',
      '-t', duration.toFixed(3),
      outputPath
    ];

    const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
    let ffmpegStderr = '';
    ffmpeg.stderr.on('data', (chunk) => {
      ffmpegStderr += chunk.toString();
    });

    const ffmpegDone = new Promise((resolve, reject) => {
      ffmpeg.on('error', reject);
      ffmpeg.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg exited with code ${code}: ${ffmpegStderr.slice(-800)}`));
      });
    });

    for (let f = 0; f < totalFrames; f++) {
      const dataUrl = await page.evaluate((idx) => window.__renderFrameIndex(idx), f);
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const frameBuf = Buffer.from(base64, 'base64');

      const ok = ffmpeg.stdin.write(frameBuf);
      if (!ok) {
        await new Promise((res) => ffmpeg.stdin.once('drain', res));
      }

      if (onProgress && (f % 5 === 0 || f === totalFrames - 1)) {
        onProgress({ status: 'rendering', frame: f + 1, totalFrames });
      }
    }

    if (onProgress) {
      onProgress({ status: 'encoding', frame: totalFrames, totalFrames });
    }
    ffmpeg.stdin.end();
    await ffmpegDone;

    const elapsedSec = ((Date.now() - startTimeMs) / 1000).toFixed(1);
    return { outputPath, totalFrames, duration, elapsedSec };
  } finally {
    await browser.close().catch(() => {});
  }
}
