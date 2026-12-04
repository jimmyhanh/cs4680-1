import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_DOWNLOAD_BYTES, createMediaPort, mediaBlocker } from '../src/integrations/media-adapter.js';
import * as realMedia from '../src/media/index.js';
import { makeEnv, readyForGeneration, type TestEnv } from './helpers.js';

// A minimal MP4 header: the production library identifies video by its 'ftyp' box.
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)]);
const HOST = 'cdn.example.org';
const TOOLS = { ffmpegPath: path.resolve('/opt/ffmpeg'), ffprobePath: path.resolve('/opt/ffprobe') };
const exists = () => true;

/** The real production library, with only its test hooks (DNS + transport) bound to local stubs. */
function stubbedLibrary(calls: string[], body: () => Buffer = () => MP4, failOnce = new Set<string>()) {
  return {
    ...realMedia,
    downloadMedia: (o: Parameters<typeof realMedia.downloadMedia>[0]) =>
      realMedia.downloadMedia({
        ...o,
        resolveIPv4: async () => ['93.184.216.34'],
        transport: async (url: URL) => {
          calls.push(url.href);
          if (failOnce.delete(url.href)) throw new Error('connection reset');
          return Readable.from([body()]);
        },
      }),
    // No ffprobe/ffmpeg in unit tests: inspection is asserted separately in the media smoke test.
    inspectMedia: async () => ({ ok: true, errors: [], durationS: 5, width: 1920, height: 1080 }),
  };
}

let env: TestEnv | undefined;

async function drain(e: TestEnv, rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    e.services.db.prepare("UPDATE generation_jobs SET next_attempt_at=NULL WHERE status IN ('pending','queued','in_progress','downloading')").run();
    await e.services.generation.tick();
  }
}
afterEach(async () => {
  await env?.close();
  env = undefined;
});

describe('media adapter configuration', () => {
  it('fails closed without tools or a trusted host list, with a clear reason', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
    expect(mediaBlocker({ mediaRoot: root, ffmpegPath: '', ffprobePath: '', allowedHosts: [HOST] })).toMatch(/FFMPEG_PATH/);
    expect(mediaBlocker({ mediaRoot: root, ...TOOLS, allowedHosts: [] }, exists)).toMatch(/MEDIA_DOWNLOAD_HOSTS is empty/);
    expect(mediaBlocker({ mediaRoot: root, ...TOOLS, allowedHosts: [HOST] }, () => false)).toMatch(/not found/);
    const port = createMediaPort(realMedia, { mediaRoot: root, ...TOOLS, allowedHosts: [] }, exists);
    expect(port.available).toBe(false);
  });

  it('downloads through the real library within its byte ceiling and only from trusted hosts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
    const calls: string[] = [];
    const port = createMediaPort(stubbedLibrary(calls), { mediaRoot: root, ...TOOLS, allowedHosts: [HOST] }, exists);
    // The generation service's default (and any larger request) is clamped to the library limit.
    const r = await port.downloadMedia({ url: `https://${HOST}/out/v.mp4`, relDir: 'PRJ-A/attempts', baseName: 'SC010-SH010-T01', expectedKind: 'video', maxBytes: 2 * 1024 ** 3 });
    expect(MAX_DOWNLOAD_BYTES).toBe(2_000_000_000);
    expect(r.mime).toBe('video/mp4');
    expect(r.bytes).toBe(MP4.length);
    expect(fs.existsSync(r.filePath)).toBe(true);
    await expect(port.downloadMedia({ url: 'https://evil.example.net/v.mp4', relDir: 'PRJ-A/attempts', baseName: 'SC010-SH010-T02', expectedKind: 'video', maxBytes: 1000 })).rejects.toThrow(/approved HTTPS destination/);
    // The library never overwrites: a second download to the same name is refused.
    await expect(port.downloadMedia({ url: `https://${HOST}/out/v.mp4`, relDir: 'PRJ-A/attempts', baseName: 'SC010-SH010-T01', expectedKind: 'video', maxBytes: 1000 })).rejects.toThrow();
  });
});

describe('generation with the real download library', () => {
  const realPort = (calls: string[], failOnce?: Set<string>) => (mediaDir: string) => createMediaPort(stubbedLibrary(calls, undefined, failOnce), { mediaRoot: mediaDir, ...TOOLS, allowedHosts: [HOST] }, exists);

  it('downloads, registers and verifies a real output end to end', async () => {
    const calls: string[] = [];
    env = await makeEnv({ mediaPort: realPort(calls) });
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: [`https://${HOST}/r/1.mp4`] }));
    await drain(env);
    expect(env.services.generation.get(job.id).status).toBe('completed');
    expect(calls).toEqual([`https://${HOST}/r/1.mp4`]);
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('creative_review');
  });

  it('adopts a file saved before a crash instead of colliding or downloading again', async () => {
    const calls: string[] = [];
    env = await makeEnv({ mediaPort: realPort(calls) });
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: [`https://${HOST}/r/1.mp4`] }));
    await drain(env);
    // Simulate a crash after the file was linked but before the asset row was committed.
    env.services.db.prepare('DELETE FROM assets WHERE attempt_id=?').run(job.attemptId);
    env.services.db.prepare("UPDATE generation_jobs SET status='downloading', completed_at=NULL, next_attempt_at=NULL WHERE id=?").run(job.id);
    // At that moment the shot had only reached provider_complete.
    const b = env.services.creative.bundle(projectId);
    b.shots.find((x) => x.id === shotId)!['state'] = 'provider_complete';
    env.services.db.prepare('UPDATE projects SET bundle=? WHERE id=?').run(JSON.stringify(b), projectId);
    await drain(env, 1);
    expect(calls).toHaveLength(1);
    expect((env.services.db.prepare('SELECT COUNT(*) n FROM assets WHERE attempt_id=?').get(job.attemptId) as { n: number }).n).toBe(1);
    expect(env.services.generation.get(job.id).status).toBe('completed');
  });

  it('keeps a registered output when a sibling output fails, and reuses it on retry', async () => {
    const calls: string[] = [];
    const second = `https://${HOST}/r/2.mp4`;
    env = await makeEnv({ mediaPort: realPort(calls, new Set([second])) });
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: [`https://${HOST}/r/1.mp4`, second] }));
    await drain(env, 2);
    expect(env.services.generation.get(job.id).status).toBe('downloading');
    await drain(env, 1);
    expect(env.services.generation.get(job.id).status).toBe('completed');
    expect(calls.filter((u) => u.endsWith('/1.mp4'))).toHaveLength(1);
    const labels = (env.services.db.prepare('SELECT label FROM assets WHERE attempt_id=? ORDER BY label').all(job.attemptId) as { label: string }[]).map((r) => r.label);
    expect(labels).toEqual([`${job.attemptId}-1`, `${job.attemptId}-2`]);
  });
});
