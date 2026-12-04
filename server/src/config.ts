import path from 'node:path';
import { z } from 'zod';

export const AUTHORIZED_REPOSITORY = 'jimmyhanh/cs4680-1';
export const HIGGSFIELD_ORIGIN = 'https://api.higgsfield.ai';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4680),
  HOST: z.string().default('127.0.0.1'),
  STUDIO_DATA_DIR: z.string().default('./data'),
  STUDIO_OWNER_PASSWORD_HASH: z.string().default(''),
  STUDIO_SESSION_SECRET: z.string().default(''),
  HIGGSFIELD_MODE: z.enum(['disabled', 'live', 'mock']).default('disabled'),
  // Credentials are only ever sent to the official API origin.
  HIGGSFIELD_BASE_URL: z.literal(HIGGSFIELD_ORIGIN).default(HIGGSFIELD_ORIGIN),
  HF_API_KEY_ID: z.string().default(''),
  HF_API_KEY_SECRET: z.string().default(''),
  HERDR_HC_PATH: z.string().default(''),
  // Herdr workspace the studio agents run in (prefix of `where`, e.g. "Outbreak agency / 2"); empty = any.
  HERDR_WORKSPACE: z.string().max(200).default(''),
  // Exclusive-repository policy (AGENTS.md): only the authorized repository may be used.
  GITHUB_REPOSITORY: z.literal(AUTHORIZED_REPOSITORY).default(AUTHORIZED_REPOSITORY),
  GITHUB_TOKEN: z.string().default(''),
  FFMPEG_PATH: z.string().default(''),
  FFPROBE_PATH: z.string().default(''),
  // Server-owned allowlist of HTTPS hostnames that generated media may be downloaded from
  // (comma separated, exact hostnames). Empty = downloads refused (fail closed).
  MEDIA_DOWNLOAD_HOSTS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean))
    .refine((hosts) => hosts.every((h) => /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h)), {
      message: 'MEDIA_DOWNLOAD_HOSTS must be exact hostnames (no scheme, port, path or wildcard)',
    }),
});

export interface StudioConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  ownerPasswordHash: string;
  sessionSecret: string;
  higgsfield: {
    mode: 'disabled' | 'live' | 'mock';
    baseUrl: string;
    keyId: string;
    keySecret: string;
  };
  herdrPath: string;
  herdrWorkspace: string;
  github: { repository: string; token: string };
  ffmpegPath: string;
  ffprobePath: string;
  mediaDownloadHosts: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): StudioConfig {
  const parsed = EnvSchema.parse(env);
  const dataDir = path.resolve(parsed.STUDIO_DATA_DIR);
  if (parsed.HIGGSFIELD_MODE === 'live' && (!parsed.HF_API_KEY_ID || !parsed.HF_API_KEY_SECRET)) {
    throw new Error('HIGGSFIELD_MODE=live requires HF_API_KEY_ID and HF_API_KEY_SECRET');
  }
  if (parsed.NODE_ENV === 'production') {
    if (!parsed.STUDIO_OWNER_PASSWORD_HASH) throw new Error('STUDIO_OWNER_PASSWORD_HASH is required in production');
    if (parsed.STUDIO_SESSION_SECRET.length < 32) throw new Error('STUDIO_SESSION_SECRET must be at least 32 characters');
    if (parsed.HIGGSFIELD_MODE === 'mock') throw new Error('HIGGSFIELD_MODE=mock is not allowed in production');
  }
  return {
    env: parsed.NODE_ENV,
    port: parsed.PORT,
    host: parsed.HOST,
    dataDir,
    dbPath: path.join(dataDir, 'studio.sqlite'),
    mediaDir: path.join(dataDir, 'media'),
    ownerPasswordHash: parsed.STUDIO_OWNER_PASSWORD_HASH,
    sessionSecret: parsed.STUDIO_SESSION_SECRET,
    higgsfield: {
      mode: parsed.HIGGSFIELD_MODE,
      baseUrl: parsed.HIGGSFIELD_BASE_URL,
      keyId: parsed.HF_API_KEY_ID,
      keySecret: parsed.HF_API_KEY_SECRET,
    },
    herdrPath: parsed.HERDR_HC_PATH,
    herdrWorkspace: parsed.HERDR_WORKSPACE,
    github: { repository: parsed.GITHUB_REPOSITORY, token: parsed.GITHUB_TOKEN },
    ffmpegPath: parsed.FFMPEG_PATH,
    ffprobePath: parsed.FFPROBE_PATH,
    mediaDownloadHosts: parsed.MEDIA_DOWNLOAD_HOSTS,
  };
}
