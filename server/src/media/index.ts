import path from 'node:path';
import { promises as fs, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { get } from 'node:https';
import { execFile } from 'node:child_process';
import type { Readable } from 'node:stream';

export type MediaKind = 'image' | 'video' | 'audio';
export class MediaError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = 'MediaError'; this.code = code; }
}
const fail = (code: string, message: string): never => { throw new MediaError(code, message); };
const segment = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const demuxers = 'mov,matroska,webm,png_pipe,jpeg_pipe,webp_pipe,mp3,wav,flac';

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
async function rootPath(mediaRoot: string): Promise<string> {
  if (!path.isAbsolute(mediaRoot)) fail('PATH', 'Media root must be absolute');
  await fs.mkdir(mediaRoot, { recursive: true });
  return fs.realpath(mediaRoot);
}
async function localFile(mediaRoot: string, filePath: string): Promise<string> {
  const root = await rootPath(mediaRoot);
  const candidate = path.resolve(filePath);
  if (!inside(root, candidate)) fail('PATH', 'Media path is outside the storage root');
  const actual = await fs.realpath(candidate);
  if (!inside(root, actual) || !(await fs.stat(actual)).isFile()) fail('PATH', 'Media must be a regular file inside storage');
  return actual;
}
async function destination(mediaRoot: string, relDir: string, name: string): Promise<string> {
  const root = await rootPath(mediaRoot);
  const dirs = relDir === '' ? [] : relDir.split('/');
  if (dirs.some(d => !segment.test(d)) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,150}$/.test(name) || name.includes('..')) {
    fail('PATH', 'Invalid media storage name');
  }
  let parent = root;
  for (const dir of dirs) {
    parent = path.join(parent, dir);
    await fs.mkdir(parent).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
    if ((await fs.lstat(parent)).isSymbolicLink() || !inside(root, await fs.realpath(parent))) fail('PATH', 'Linked media directories are forbidden');
  }
  return path.join(parent, name);
}
async function digest(file: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash('sha256'); let bytes = 0;
  for await (const chunk of createReadStream(file)) { const data = Buffer.from(chunk); bytes += data.length; hash.update(data); }
  return { bytes, sha256: hash.digest('hex') };
}

/** Fail closed on IPv6 and non-public IPv4; only this validated address reaches the socket. */
export function isPublicIPv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false;
  const [a = 0, b = 0, c = 0] = parts.map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}
export function validateDownloadUrl(raw: string, allowedHosts: readonly string[]): URL {
  let url: URL;
  try { url = new URL(raw); } catch { return fail('URL', 'Invalid media URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443') ||
      !allowedHosts.includes(url.hostname) || !/^[a-z0-9.-]+$/.test(url.hostname) || !url.hostname.includes('.')) {
    fail('URL', 'Media URL is not an approved HTTPS destination');
  }
  return url;
}
type Transport = (url: URL, address: string, signal: AbortSignal) => Promise<Readable>;
const downloadTransport: Transport = (url, address, signal) => new Promise((resolve, reject) => {
  const request = get(url, {
    agent: false, signal, family: 4,
    // Preserve hostname/SNI and certificate checks; never resolve a second time.
    lookup: (_host, _options, callback) => callback(null, address, 4),
    headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' },
  }, response => {
    if (response.statusCode !== 200) { response.destroy(); reject(new MediaError('DOWNLOAD', 'Media server rejected download or redirected')); return; }
    resolve(response);
  });
  request.on('error', () => reject(new MediaError('DOWNLOAD', 'Media connection failed')));
});

function signature(data: Buffer, kind: MediaKind): { mime: string; ext: string } {
  if (kind === 'image') {
    if (data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mime: 'image/png', ext: 'png' };
    if (data[0] === 255 && data[1] === 216 && data[2] === 255) return { mime: 'image/jpeg', ext: 'jpg' };
    if (data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  }
  if (kind === 'video') {
    if (data.toString('ascii',4,8) === 'ftyp') return { mime: 'video/mp4', ext: 'mp4' };
    if (data.subarray(0,4).equals(Buffer.from([26,69,223,163]))) return { mime: 'video/webm', ext: 'webm' };
  }
  if (kind === 'audio') {
    if (data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WAVE') return { mime: 'audio/wav', ext: 'wav' };
    if (data.toString('ascii',0,4) === 'fLaC') return { mime: 'audio/flac', ext: 'flac' };
    if (data.toString('ascii',0,3) === 'ID3' || (data[0] === 255 && ((data[1] ?? 0) & 224) === 224)) return { mime: 'audio/mpeg', ext: 'mp3' };
    if (data.toString('ascii',4,8) === 'ftyp') return { mime: 'audio/mp4', ext: 'm4a' };
  }
  return fail('FORMAT', 'Unsupported or mismatched binary media signature');
}
async function fileSignature(file: string, kind: MediaKind) {
  const handle = await fs.open(file, 'r');
  try { const header = Buffer.alloc(32); const { bytesRead } = await handle.read(header, 0, 32, 0); return signature(header.subarray(0, bytesRead), kind); }
  finally { await handle.close(); }
}

export interface DownloadOptions {
  url: string; mediaRoot: string; relDir: string; baseName: string; expectedKind: MediaKind; maxBytes: number;
  allowedHosts: readonly string[]; signal?: AbortSignal;
  /** Test-only server dependency injection; never bind these options to HTTP input. */
  resolveIPv4?: (host: string) => Promise<string[]>; transport?: Transport;
}
export async function downloadMedia(opts: DownloadOptions) {
  if (!segment.test(opts.baseName) || !Number.isSafeInteger(opts.maxBytes) || opts.maxBytes < 1 || opts.maxBytes > 2_000_000_000) fail('LIMIT', 'Invalid download limits');
  const url = validateDownloadUrl(opts.url, opts.allowedHosts);
  const addresses = await (opts.resolveIPv4 ?? resolve4)(url.hostname);
  if (!addresses.length || addresses.some(a => !isPublicIPv4(a))) fail('SSRF', 'Media DNS includes a non-public address');
  const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(opts.signal ? [opts.signal] : [])]);
  signal.throwIfAborted();
  const temp = await destination(opts.mediaRoot, opts.relDir, `${randomUUID()}.partial`);
  const handle = await fs.open(temp, 'wx', 0o600);
  let stream: Readable | undefined;
  try {
    stream = await (opts.transport ?? downloadTransport)(url, addresses[0]!, signal);
    signal.addEventListener('abort', () => stream?.destroy(new MediaError('ABORT', 'Download aborted')), { once: true });
    signal.throwIfAborted();
    let bytes = 0;
    for await (const chunk of stream) {
      const data = Buffer.from(chunk); bytes += data.length;
      if (bytes > opts.maxBytes) fail('LIMIT', 'Media exceeds download byte limit');
      await handle.writeFile(data);
    }
    if (!bytes) fail('FORMAT', 'Empty media response');
    await handle.close();
    const format = await fileSignature(temp, opts.expectedKind);
    const filePath = await destination(opts.mediaRoot, opts.relDir, `${opts.baseName}.${format.ext}`);
    const metadata = await digest(temp);
    // Atomic create without clobbering another concurrent download or approved asset.
    await fs.link(temp, filePath);
    return { filePath, relPath: path.relative(await rootPath(opts.mediaRoot), filePath).split(path.sep).join('/'), ...metadata, mime: format.mime };
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError('DOWNLOAD', 'Media download failed; existing assets were preserved');
  } finally {
    stream?.destroy(); await handle.close().catch(() => undefined); await fs.unlink(temp).catch(() => undefined);
  }
}

export function runMediaTool(executable: string, args: string[], signal?: AbortSignal): Promise<string> {
  if (!executable) return Promise.reject(new MediaError('TOOL_MISSING', 'Media executable is not configured'));
  return new Promise((resolve, reject) => {
    execFile(executable, args, { windowsHide: true, timeout: 300_000, maxBuffer: 2_000_000, signal, encoding: 'utf8', shell: false }, (error, stdout) => {
      if (error) reject(new MediaError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'TOOL_MISSING' : 'TOOL_FAILED', 'Media tool unavailable or media processing failed'));
      else resolve(stdout);
    });
  });
}
export interface InspectExpectation { durationS?: number; width?: number; height?: number; fps?: number }
export interface InspectResult extends InspectExpectation { ok: boolean; errors: string[]; videoCodec?: string; audioCodec?: string }
interface Probe { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }[] }
export interface InspectOptions { mediaRoot: string; ffprobePath: string; ffmpegPath: string; filePath: string; expectedKind: MediaKind; expect?: InspectExpectation; signal?: AbortSignal }
export async function inspectMedia(opts: InspectOptions): Promise<InspectResult> {
  const file = await localFile(opts.mediaRoot, opts.filePath);
  await fileSignature(file, opts.expectedKind);
  const input = ['-protocol_whitelist', 'file', '-format_whitelist', demuxers, '-i', file];
  let probe: Probe;
  try { probe = JSON.parse(await runMediaTool(opts.ffprobePath, ['-v','error', ...input, '-show_format','-show_streams','-of','json'], opts.signal)) as Probe; }
  catch (error) { if (error instanceof MediaError && error.code === 'TOOL_MISSING') throw error; return { ok: false, errors: ['Media probe failed'] }; }
  const video = probe.streams?.find(s => s.codec_type === 'video');
  const audio = probe.streams?.find(s => s.codec_type === 'audio');
  const [num = 0, den = 0] = (video?.avg_frame_rate ?? '0/0').split('/').map(Number);
  const result: InspectResult = { ok: false, errors: [], durationS: Number(probe.format?.duration), width: video?.width, height: video?.height, fps: den ? num / den : undefined, videoCodec: video?.codec_name, audioCodec: audio?.codec_name };
  if (opts.expectedKind === 'audio' ? !audio : !video) result.errors.push('Expected media stream is missing');
  if (opts.expectedKind !== 'image' && (!Number.isFinite(result.durationS) || result.durationS! <= 0 || result.durationS! > 14400)) result.errors.push('Invalid or excessive media duration');
  if (video && (!video.width || !video.height || video.width > 8192 || video.height > 8192)) result.errors.push('Invalid or excessive frame size');
  for (const key of ['durationS','width','height','fps'] as const) {
    const expected = opts.expect?.[key];
    if (expected !== undefined && (!Number.isFinite(expected) || !Number.isFinite(result[key]) || Math.abs(result[key]! - expected) > (key === 'durationS' ? 0.25 : key === 'fps' ? 0.05 : 0))) result.errors.push(`${key} does not match expectation`);
  }
  if (!result.errors.length) {
    try { await runMediaTool(opts.ffmpegPath, ['-v','error','-nostdin','-xerror','-err_detect','explode', ...input, '-map','0:v?','-map','0:a?','-f','null','-'], opts.signal); }
    catch (error) { if (error instanceof MediaError && error.code === 'TOOL_MISSING') throw error; result.errors.push('Full media decode failed'); }
  }
  if (!Number.isFinite(result.durationS)) delete result.durationS;
  result.ok = result.errors.length === 0;
  return result;
}

export interface AssembleOptions { mediaRoot: string; ffmpegPath: string; ffprobePath: string; inputs: string[]; outputPath: string; width: number; height: number; fps: number; signal?: AbortSignal }
/** Technical assembly only. Caller must resolve approved persisted assets and enforce final review. */
export async function assembleMovie(opts: AssembleOptions) {
  if (!opts.inputs.length || opts.inputs.length > 32 || ![opts.width,opts.height,opts.fps].every(Number.isInteger) || opts.width < 16 || opts.height < 16 || opts.width > 3840 || opts.height > 2160 || opts.width % 2 || opts.height % 2 || opts.fps < 1 || opts.fps > 60) fail('LIMIT', 'Invalid movie dimensions, frame rate, or shot count');
  const root = await rootPath(opts.mediaRoot);
  const proposed = path.resolve(opts.outputPath);
  if (!inside(root, proposed) || path.extname(proposed) !== '.mp4') fail('PATH', 'Movie output must be an MP4 inside media storage');
  const rel = path.relative(root, path.dirname(proposed)).split(path.sep).join('/');
  const output = await destination(root, rel, path.basename(proposed));
  const args: string[] = ['-v','error','-nostdin','-n'];
  const filters: string[] = []; const mappings: string[] = []; let durationS = 0;
  for (const [i, input] of opts.inputs.entries()) {
    const file = await localFile(root, input);
    if (file === output) fail('PATH', 'Movie cannot replace its input');
    const info = await inspectMedia({ ...opts, filePath: file, expectedKind: 'video' });
    if (!info.ok || !info.durationS) return fail('INVALID_MEDIA', 'Movie input failed inspection');
    durationS += info.durationS;
    if (durationS > 7200) fail('LIMIT', 'Movie exceeds two hours');
    args.push('-protocol_whitelist','file','-format_whitelist',demuxers,'-i',file);
    filters.push(`[${i}:v:0]scale=${opts.width}:${opts.height}:force_original_aspect_ratio=decrease,pad=${opts.width}:${opts.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${opts.fps},format=yuv420p,setpts=PTS-STARTPTS[v${i}]`);
    filters.push(info.audioCodec ? `[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${info.durationS},asetpts=PTS-STARTPTS[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${info.durationS},asetpts=PTS-STARTPTS[a${i}]`);
    mappings.push(`[v${i}][a${i}]`);
  }
  filters.push(`${mappings.join('')}concat=n=${opts.inputs.length}:v=1:a=1[v][a]`);
  const temp = path.join(path.dirname(output), `${randomUUID()}.mp4`);
  try {
    await runMediaTool(opts.ffmpegPath, [...args,'-filter_complex',filters.join(';'),'-map','[v]','-map','[a]','-c:v','libx264','-preset','fast','-crf','20','-c:a','aac','-movflags','+faststart','-t',String(durationS),temp], opts.signal);
    const checked = await inspectMedia({ ...opts, filePath: temp, expectedKind: 'video', expect: { durationS, width: opts.width, height: opts.height, fps: opts.fps } });
    if (!checked.ok || !checked.durationS) fail('INVALID_MEDIA', 'Encoded movie failed verification');
    const metadata = await digest(temp);
    await fs.link(temp, output);
    return { outputPath: output, ...metadata, durationS: checked.durationS };
  } finally { await fs.unlink(temp).catch(() => undefined); }
}
