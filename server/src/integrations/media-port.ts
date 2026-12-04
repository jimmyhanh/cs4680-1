/**
 * Port to the media pipeline owned by Production Engineer t1m (server/src/media/**).
 * The engineer side depends only on these types; main.ts adapts t1m's exports
 * (downloadMedia, inspectMedia, assembleMovie) to this interface.
 * Contract agreed 2026-12-04: the media library returns verified file metadata only and
 * never sets workflow states; the generation service maps results onto the shot states.
 */
export type MediaKind = 'image' | 'video' | 'audio';

export interface DownloadResult {
  filePath: string;
  bytes: number;
  sha256: string;
  mime: string;
}

export interface InspectExpectation {
  durationS?: number;
  width?: number;
  height?: number;
  fps?: number;
}

export interface InspectResult {
  ok: boolean;
  errors: string[];
  durationS?: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
}

export interface AssembleResult {
  outputPath: string;
  bytes: number;
  sha256: string;
  durationS: number;
}

export interface MediaPort {
  readonly available: boolean;
  readonly reason: string;
  /** relDir is relative to the media root, e.g. "PRJ-X/attempts". */
  downloadMedia(opts: { url: string; relDir: string; baseName: string; expectedKind: MediaKind; maxBytes: number; signal?: AbortSignal }): Promise<DownloadResult>;
  inspectMedia(opts: { filePath: string; expectedKind: MediaKind; expect?: InspectExpectation }): Promise<InspectResult>;
  assembleMovie(opts: { inputs: string[]; outputPath: string; width: number; height: number; fps: number; signal?: AbortSignal }): Promise<AssembleResult>;
}

export class MediaUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'MediaUnavailableError';
  }
}

/** Used until the media module is delivered or when ffmpeg/ffprobe are not configured. */
export function unavailableMedia(reason: string): MediaPort {
  const fail = async (): Promise<never> => {
    throw new MediaUnavailableError(reason);
  };
  return { available: false, reason, downloadMedia: fail, inspectMedia: fail, assembleMovie: fail };
}
