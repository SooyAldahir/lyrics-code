import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderVideoToMp4 } from './renderer.js';
import { alignLyricsWithAudio } from './aligner.js';
import {
  searchMusicAndLyrics,
  getLrclibTrackById,
  isAllowedPreviewUrl,
  downloadAuthorizedPreview,
  sliceAudioFragment,
  alignPreviewWithLrclib
} from './music-search.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const OUTPUT_DIR = path.join(__dirname, 'outputs');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const PREVIEW_CACHE_DIR = path.join(UPLOAD_DIR, 'preview-cache');

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(PREVIEW_CACHE_DIR, { recursive: true });

async function getCachedPreviewFile(previewUrl) {
  if (!isAllowedPreviewUrl(previewUrl)) {
    throw new Error('URL de preview no autorizada.');
  }
  const hash = crypto.createHash('sha1').update(previewUrl).digest('hex');
  const ext = previewUrl.includes('.mp3') ? '.mp3' : '.m4a';
  const filePath = path.join(PREVIEW_CACHE_DIR, `${hash}${ext}`);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 1024) {
    await downloadAuthorizedPreview(previewUrl, filePath);
  }
  return filePath;
}

async function resolveAudioInput({ file, useDemoAudio, previewUrl }) {
  if (file) return { path: file.path, isTempUpload: true };
  if (previewUrl) return { path: await getCachedPreviewFile(previewUrl), isTempUpload: false };
  if (useDemoAudio) return { path: path.join(PUBLIC_DIR, 'demo/neon-syntax-demo.mp3'), isTempUpload: false };
  throw new Error('No se proporcionó ninguna fuente de audio.');
}

export function createApp() {
  const app = express();
  const upload = multer({ dest: UPLOAD_DIR });
  const jobs = new Map();

  app.use(express.json({ limit: '25mb' }));
  app.use('/three', express.static(path.join(__dirname, 'node_modules/three')));
  app.use('/outputs', express.static(OUTPUT_DIR));
  app.use(express.static(PUBLIC_DIR));

  // Music Search (LRCLIB + authorized iTunes/Deezer catalog previews & covers)
  app.get('/api/music/search', async (req, res) => {
    try {
      const track = String(req.query.track || '');
      const artist = String(req.query.artist || '');
      const data = await searchMusicAndLyrics({ track, artist });
      res.json(data);
    } catch (err) {
      console.error('[Music Search Error]', err);
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/music/track/:id', async (req, res) => {
    try {
      const data = await getLrclibTrackById(req.params.id);
      res.json(data);
    } catch (err) {
      console.error('[LRCLIB Get Error]', err);
      res.status(404).json({ error: err.message });
    }
  });

  app.get('/api/music/preview-audio', async (req, res) => {
    try {
      const previewUrl = String(req.query.url || '');
      const filePath = await getCachedPreviewFile(previewUrl);
      const mime = filePath.endsWith('.mp3') ? 'audio/mpeg' : 'audio/mp4';
      res.setHeader('Content-Type', mime);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.sendFile(filePath, { dotfiles: 'allow' });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/music/align-preview', async (req, res) => {
    try {
      const { previewUrl, lrclibLines, language = 'auto' } = req.body || {};
      if (!previewUrl || !Array.isArray(lrclibLines) || lrclibLines.length === 0) {
        return res.status(400).json({ error: 'Se requiere previewUrl y líneas de letra.' });
      }
      const result = await alignPreviewWithLrclib({ previewUrl, lrclibLines, language });
      res.json(result);
    } catch (err) {
      console.error('[Preview Align Error]', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/align', upload.single('audio'), async (req, res) => {
    let slicedTempPath = null;
    try {
      const lyricLines = JSON.parse(req.body.lyricLines || '[]');
      const language = req.body.language || 'auto';
      const useDemoAudio = req.body.useDemoAudio === 'true';
      const previewUrl = req.body.previewUrl || '';
      const fragmentStart = parseFloat(req.body.fragmentStart || '0') || 0;
      const fragmentEnd = parseFloat(req.body.fragmentEnd || '0') || 0;
      const resolved = await resolveAudioInput({
        file: req.file,
        useDemoAudio,
        previewUrl
      });

      const clientSliced = req.body.clientSlicedFragment === 'true';
      let audioPath = resolved.path;
      let fragmentSliced = clientSliced;
      if (!clientSliced && fragmentEnd > fragmentStart + 0.4) {
        slicedTempPath = path.join(UPLOAD_DIR, `align-frag-${crypto.randomBytes(6).toString('hex')}.wav`);
        await sliceAudioFragment(audioPath, slicedTempPath, fragmentStart, fragmentEnd);
        audioPath = slicedTempPath;
        fragmentSliced = true;
      }

      const result = await alignLyricsWithAudio({
        audioPath,
        lyricLines,
        language
      });

      res.json({ ...result, fragmentSliced });
    } catch (err) {
      console.error('[Align Error]', err);
      res.status(500).json({ error: err.message });
    } finally {
      if (req.file) {
        fs.unlink(req.file.path, () => {});
      }
      if (slicedTempPath) {
        fs.unlink(slicedTempPath, () => {});
      }
    }
  });

  app.post('/api/render', upload.single('audio'), async (req, res) => {
    let slicedTempPath = null;
    try {
      const payload = JSON.parse(req.body.payload);
      const useDemoAudio = req.body.useDemoAudio === 'true';
      const previewUrl = req.body.previewUrl || '';
      const fragmentStart = parseFloat(req.body.fragmentStart || '0') || 0;
      const fragmentEnd = parseFloat(req.body.fragmentEnd || '0') || 0;

      const resolved = await resolveAudioInput({
        file: req.file,
        useDemoAudio,
        previewUrl
      });

      let audioPath = resolved.path;
      const jobId = crypto.randomBytes(6).toString('hex');
      const outFilename = `lyrics-code-${jobId}.mp4`;
      const outputPath = path.join(OUTPUT_DIR, outFilename);

      // Slice authorized audio fragment if a sub-range [fragmentStart, fragmentEnd] was selected
      if (fragmentEnd > fragmentStart + 0.4) {
        slicedTempPath = path.join(UPLOAD_DIR, `frag-${jobId}.m4a`);
        await sliceAudioFragment(audioPath, slicedTempPath, fragmentStart, fragmentEnd);
        audioPath = slicedTempPath;
      }

      const safeFps = Math.max(24, Math.min(60, Math.round(Number(payload.fps) || 30)));
      const safeWidth = Math.max(540, Math.min(2160, Math.round(Number(payload.width) || 1080)));
      const safeHeight = Math.max(960, Math.min(3840, Math.round(Number(payload.height) || 1920)));
      const job = {
        id: jobId,
        status: 'rendering',
        frame: 0,
        totalFrames: Math.round((payload.timeline?.duration || 28) * safeFps),
        width: safeWidth,
        height: safeHeight,
        fps: safeFps,
        clients: new Set(),
        videoUrl: `/outputs/${outFilename}`
      };
      jobs.set(jobId, job);

      const port = req.socket.localPort;
      const serverBaseUrl = `http://127.0.0.1:${port}`;

      // Run render asynchronously so client receives SSE updates
      renderVideoToMp4({
        serverBaseUrl,
        payload,
        audioPath,
        outputPath,
        onProgress: (prog) => {
          Object.assign(job, prog);
          const msg = `data: ${JSON.stringify(prog)}\n\n`;
          for (const client of job.clients) {
            client.write(msg);
          }
        }
      })
        .then((result) => {
          const doneMsg = {
            status: 'done',
            videoUrl: job.videoUrl,
            elapsedSec: result.elapsedSec,
            totalFrames: result.totalFrames,
            width: safeWidth,
            height: safeHeight,
            fps: safeFps
          };
          Object.assign(job, doneMsg);
          const msg = `data: ${JSON.stringify(doneMsg)}\n\n`;
          for (const client of job.clients) {
            client.write(msg);
            client.end();
          }
        })
        .catch((err) => {
          console.error('[Render Error]', err);
          const errMsg = { status: 'error', error: err.message };
          Object.assign(job, errMsg);
          const msg = `data: ${JSON.stringify(errMsg)}\n\n`;
          for (const client of job.clients) {
            client.write(msg);
            client.end();
          }
        })
        .finally(() => {
          if (req.file) {
            fs.unlink(req.file.path, () => {});
          }
          if (slicedTempPath) {
            fs.unlink(slicedTempPath, () => {});
          }
        });

      res.json({ jobId });
    } catch (err) {
      if (slicedTempPath) fs.unlink(slicedTempPath, () => {});
      res.status(500).send(err.message);
    }
  });

  app.get('/api/render/:jobId/events', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).end();
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    job.clients.add(res);
    res.write(`data: ${JSON.stringify({ status: job.status, frame: job.frame, totalFrames: job.totalFrames, videoUrl: job.videoUrl, elapsedSec: job.elapsedSec, error: job.error })}\n\n`);

    if (job.status === 'done' || job.status === 'error') {
      res.end();
      job.clients.delete(res);
      return;
    }

    req.on('close', () => {
      job.clients.delete(res);
    });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const PORT = process.env.PORT || 3456;
  const app = createApp();
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`Music Lyrics as Source Code Studio running at http://127.0.0.1:${PORT}`);
  });
}
