/**
 * Media smoke test with REAL ffmpeg/ffprobe (run by `npm run test:media`).
 * Without FFMPEG_PATH/FFPROBE_PATH it is skipped, unless REQUIRE_MEDIA_TOOLS=1, where it fails.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createMediaPort } from '../src/integrations/media-adapter.js';
import * as realMedia from '../src/media/index.js';

const ffmpegPath = process.env['FFMPEG_PATH'] ?? '';
const ffprobePath = process.env['FFPROBE_PATH'] ?? '';
const required = process.env['REQUIRE_MEDIA_TOOLS'] === '1';
const present = Boolean(ffmpegPath && ffprobePath && fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath));

describe('media tools', () => {
  it.runIf(required)('are installed when REQUIRE_MEDIA_TOOLS=1', () => {
    expect(present, `FFMPEG_PATH (${ffmpegPath || 'unset'}) and FFPROBE_PATH (${ffprobePath || 'unset'}) must point to real executables`).toBe(true);
  });
});

describe.runIf(present)('media pipeline with real ffmpeg/ffprobe', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-smoke-'));
  const clip = (name: string, seconds: number, audio: boolean): string => {
    const out = path.join(root, `${name}.mp4`);
    const args = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${seconds}`];
    if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`, '-c:a', 'aac');
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest', '-y', out);
    execFileSync(ffmpegPath, args);
    return out;
  };

  it('downloads, inspects and assembles real video through the server adapter', async () => {
    const a = clip('src-a', 2, true);
    const b = clip('src-b', 1, false);
    // Downloads go through the real library; only DNS and transport are local stubs.
    const lib = {
      ...realMedia,
      downloadMedia: (o: Parameters<typeof realMedia.downloadMedia>[0]) =>
        realMedia.downloadMedia({ ...o, resolveIPv4: async () => ['93.184.216.34'], transport: async (u: URL) => Readable.from([fs.readFileSync(u.pathname.endsWith('a.mp4') ? a : b)]) }),
    };
    const port = createMediaPort(lib, { mediaRoot: root, ffmpegPath, ffprobePath, allowedHosts: ['cdn.example.org'] });
    expect(port.available).toBe(true);
    const dlA = await port.downloadMedia({ url: 'https://cdn.example.org/a.mp4', relDir: 'PRJ/attempts', baseName: 'SH010-T01', expectedKind: 'video', maxBytes: 2 * 1024 ** 3 });
    const dlB = await port.downloadMedia({ url: 'https://cdn.example.org/b.mp4', relDir: 'PRJ/attempts', baseName: 'SH020-T01', expectedKind: 'video', maxBytes: 2_000_000_000 });

    const ok = await port.inspectMedia({ filePath: dlA.filePath, expectedKind: 'video', expect: { durationS: 2 } });
    expect(ok.errors).toEqual([]);
    expect(ok.ok).toBe(true);
    const wrong = await port.inspectMedia({ filePath: dlB.filePath, expectedKind: 'video', expect: { durationS: 5 } });
    expect(wrong.ok).toBe(false);

    const movie = await port.assembleMovie({ inputs: [dlA.filePath, dlB.filePath], outputPath: path.join(root, 'PRJ', 'final.mp4'), width: 1280, height: 720, fps: 24 });
    expect(movie.durationS).toBeGreaterThan(2.7);
    expect(movie.durationS).toBeLessThan(3.3);
    const check = await port.inspectMedia({ filePath: movie.outputPath, expectedKind: 'video', expect: { width: 1280, height: 720 } });
    expect(check.errors).toEqual([]);
    expect(check.audioCodec).toBeTruthy();
  }, 120_000);
});
