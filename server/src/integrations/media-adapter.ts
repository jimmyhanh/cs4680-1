import fs from 'node:fs';
import path from 'node:path';
import type * as MediaLib from '../media/index.js';
import { unavailableMedia, type MediaPort } from './media-port.js';

/** Hard ceiling of the production media library (downloadMedia rejects anything larger). */
export const MAX_DOWNLOAD_BYTES = 2_000_000_000;

export interface MediaSettings {
  mediaRoot: string;
  ffmpegPath: string;
  ffprobePath: string;
  /** Server-owned exact hostnames that generated media may come from. Never request input. */
  allowedHosts: readonly string[];
}

type Library = Pick<typeof MediaLib, 'downloadMedia' | 'inspectMedia' | 'assembleMovie'>;

/** Why the media pipeline cannot run with these settings, or null when it can. */
export function mediaBlocker(s: MediaSettings, exists: (p: string) => boolean = fs.existsSync): string | null {
  if (!s.ffmpegPath || !s.ffprobePath) return 'FFMPEG_PATH and FFPROBE_PATH are not configured';
  for (const p of [s.ffmpegPath, s.ffprobePath]) if (!path.isAbsolute(p) || !exists(p)) return `Media tool not found: ${p}`;
  if (!s.allowedHosts.length) return 'MEDIA_DOWNLOAD_HOSTS is empty: no media host is trusted, so generated outputs cannot be downloaded (fail closed)';
  return null;
}

/**
 * Binds the Production media library to the MediaPort with server-owned settings only:
 * media root, tool paths and the trusted host allowlist come from configuration; the
 * library's test hooks (resolveIPv4, transport) are never forwarded.
 */
export function createMediaPort(lib: Library, s: MediaSettings, exists?: (p: string) => boolean): MediaPort {
  const blocker = mediaBlocker(s, exists);
  if (blocker) return unavailableMedia(blocker);
  fs.mkdirSync(s.mediaRoot, { recursive: true });
  return {
    available: true,
    reason: '',
    async downloadMedia(o) {
      const r = await lib.downloadMedia({
        url: o.url,
        relDir: o.relDir,
        baseName: o.baseName,
        expectedKind: o.expectedKind,
        maxBytes: Math.min(o.maxBytes, MAX_DOWNLOAD_BYTES),
        mediaRoot: s.mediaRoot,
        allowedHosts: s.allowedHosts,
        ...(o.signal ? { signal: o.signal } : {}),
      });
      return { filePath: r.filePath, bytes: r.bytes, sha256: r.sha256, mime: r.mime };
    },
    async inspectMedia(o) {
      return lib.inspectMedia({ filePath: o.filePath, expectedKind: o.expectedKind, ...(o.expect ? { expect: o.expect } : {}), mediaRoot: s.mediaRoot, ffprobePath: s.ffprobePath, ffmpegPath: s.ffmpegPath });
    },
    async assembleMovie(o) {
      const r = await lib.assembleMovie({ inputs: o.inputs, outputPath: o.outputPath, width: o.width, height: o.height, fps: o.fps, ...(o.signal ? { signal: o.signal } : {}), mediaRoot: s.mediaRoot, ffmpegPath: s.ffmpegPath, ffprobePath: s.ffprobePath });
      // The library verifies the encoded movie; a missing duration means that check did not hold.
      if (r.durationS === undefined || !Number.isFinite(r.durationS)) throw new Error('Assembled movie has no verified duration');
      return { outputPath: r.outputPath, bytes: r.bytes, sha256: r.sha256, durationS: r.durationS };
    },
  };
}
