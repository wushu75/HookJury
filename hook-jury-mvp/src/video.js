// Video validation and sanitising. Every upload is checked by its actual bytes
// and by ffprobe, then rewritten by ffmpeg with all container/stream metadata
// removed (this strips GPS location, device names, creation dates, etc.).
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';

export class VideoError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true; }
}

// Codecs browsers can play inside each container without re-encoding.
const COPYABLE = {
  mp4: { video: ['h264'], audio: ['aac', 'mp3'] },
  webm: { video: ['vp8', 'vp9', 'av1'], audio: ['opus', 'vorbis'] },
};

export async function sniffContainer(file) {
  const fh = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(16);
    await fh.read(buf, 0, 16, 0);
    if (buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
    const box = buf.toString('latin1', 4, 8);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) return 'mp4'; // MP4 / MOV / M4V
    return null;
  } finally {
    await fh.close();
  }
}

function run(bin, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < 1e6) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 1e5) err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error(`${bin} exited with ${code}`), { stderr: err }));
    });
  });
}

export async function probe(cfg, file) {
  let json;
  try {
    json = JSON.parse(await run(cfg.video.ffprobePath, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
    ], 30_000));
  } catch (e) {
    if (e.code === 'ENOENT') throw new VideoError('Video processing is not available on this server.', 503);
    throw new VideoError('That file could not be read as a video.');
  }
  const video = (json.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const audio = (json.streams || []).find((s) => s.codec_type === 'audio');
  const duration = Number(json.format?.duration ?? video?.duration);
  if (!video) throw new VideoError('That file has no video track.');
  if (!Number.isFinite(duration) || duration <= 0) throw new VideoError('Could not determine the clip length.');
  return { duration, videoCodec: video.codec_name, audioCodec: audio?.codec_name || null };
}

/**
 * Validate and sanitise an uploaded clip.
 * Returns { outFile, container, mime, durationMs, sizeBytes }.
 */
export async function processUpload(cfg, inFile, outBase) {
  const container = await sniffContainer(inFile);
  if (!container) throw new VideoError('Please upload an MP4, MOV or WebM video.', 415);

  const info = await probe(cfg, inFile);
  if (info.duration > cfg.video.maxDurationSeconds + 0.5) {
    throw new VideoError(`Clips can be at most ${cfg.video.maxDurationSeconds} seconds. Trim it to just the opening.`);
  }

  const ok = COPYABLE[container];
  const canCopy = ok.video.includes(info.videoCodec) && (!info.audioCodec || ok.audio.includes(info.audioCodec));
  const outContainer = canCopy ? container : 'mp4';
  const outFile = `${outBase}.${outContainer}`;

  const common = ['-y', '-v', 'error', '-i', inFile,
    '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
    '-metadata', 'creation_time=', '-sn', '-dn'];
  const codec = canCopy
    ? ['-c', 'copy']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
       '-vf', 'scale=trunc(min(iw\\,1080)/2)*2:-2', '-c:a', 'aac', '-b:a', '128k'];
  const tail = outContainer === 'mp4' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'webm'];

  try {
    await run(cfg.video.ffmpegPath, [...common, ...codec, ...tail, outFile], 180_000);
  } catch (e) {
    await fs.rm(outFile, { force: true });
    if (e.code === 'ENOENT') throw new VideoError('Video processing is not available on this server.', 503);
    throw new VideoError('We could not process that video. Try exporting it as MP4 (H.264).');
  }
  const { size } = await fs.stat(outFile);
  return {
    outFile,
    container: outContainer,
    mime: outContainer === 'mp4' ? 'video/mp4' : 'video/webm',
    durationMs: Math.round(info.duration * 1000),
    sizeBytes: size,
  };
}
