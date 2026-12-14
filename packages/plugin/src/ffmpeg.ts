import type {
  AudioChannels,
  AudioSampleRate,
  MaxHeight,
  ProcessVideoClipPayload,
  VideoCodec,
  VideoQuality,
} from '@recorder/contracts';

export const FFMPEG_FALLBACK_PATHS = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] as const;

const CLIP_MODES: readonly string[] = ['copy', 'encode'];
const VIDEO_CODECS: readonly VideoCodec[] = ['h264', 'h265', 'av1'];
const VIDEO_QUALITIES: readonly VideoQuality[] = ['high', 'balanced', 'small'];
const MAX_HEIGHTS: readonly MaxHeight[] = [2160, 1440, 1080, 720, 480, null];
const AUDIO_CHANNELS: readonly AudioChannels[] = ['stereo', 'mono'];
const AUDIO_SAMPLE_RATES: readonly AudioSampleRate[] = [44_100, 48_000];

export interface FfmpegArgumentsOptions {
  sourcePath: string;
  outputPath: string;
  request: ProcessVideoClipPayload;
}

export function resolveFfmpegPath(
  preferredPath: unknown,
  fileInPath: (path: string) => boolean,
): string | undefined {
  const preferred = typeof preferredPath === 'string' ? preferredPath.trim() : '';
  const candidates = [preferred, ...FFMPEG_FALLBACK_PATHS];

  return candidates.find((candidate) => candidate.length > 0 && fileInPath(candidate));
}

export function isLocalSourcePath(sourcePath: string): boolean {
  return sourcePath.startsWith('/') && !sourcePath.includes('://');
}

export function timestampToSeconds(timestamp: string): number | undefined {
  const match = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(timestamp);
  if (!match) return undefined;

  const [, hours, minutes, seconds] = match;
  if (hours === undefined || minutes === undefined || seconds === undefined) return undefined;
  return Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds);
}

export function isValidClipRange(startPosition: string, endPosition: string): boolean {
  const start = timestampToSeconds(startPosition);
  const end = timestampToSeconds(endPosition);
  return start !== undefined && end !== undefined && end > start;
}

function isOneOf<T>(allowed: readonly T[], value: unknown): value is T {
  return allowed.includes(value as T);
}

/** Strictly validates a message coming from the sidebar webview before it reaches ffmpeg. */
export function isProcessVideoClipPayload(value: unknown): value is ProcessVideoClipPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Partial<Record<keyof ProcessVideoClipPayload, unknown>>;
  const audio = payload.audio as Partial<Record<string, unknown>> | null | undefined;

  return (
    typeof payload.startPos === 'string' &&
    typeof payload.endPos === 'string' &&
    isValidClipRange(payload.startPos, payload.endPos) &&
    isOneOf(CLIP_MODES, payload.mode) &&
    isOneOf(VIDEO_CODECS, payload.codec) &&
    isOneOf(VIDEO_QUALITIES, payload.quality) &&
    isOneOf(MAX_HEIGHTS, payload.maxHeight) &&
    typeof payload.hwaccel === 'boolean' &&
    typeof payload.verticalCrop === 'boolean' &&
    typeof audio === 'object' &&
    audio !== null &&
    typeof audio.enabled === 'boolean' &&
    isOneOf(AUDIO_CHANNELS, audio.channels) &&
    isOneOf(AUDIO_SAMPLE_RATES, audio.sampleRate)
  );
}

export function createClipOutputPath(sourcePath: string, filename: string): string {
  const lastSlash = sourcePath.lastIndexOf('/');
  const directory = lastSlash >= 0 ? sourcePath.slice(0, lastSlash) : '';
  const lastDot = filename.lastIndexOf('.');
  const basename = (lastDot > 0 ? filename.slice(0, lastDot) : filename).trim() || 'clip';
  const outputName = `${basename}_clip.mp4`;

  return directory ? `${directory}/${outputName}` : lastSlash === 0 ? `/${outputName}` : outputName;
}

export function createAvailableClipOutputPath(
  sourcePath: string,
  filename: string,
  fileExists: (path: string) => boolean,
): string {
  const preferredPath = createClipOutputPath(sourcePath, filename);
  if (!fileExists(preferredPath)) return preferredPath;

  const stem = preferredPath.slice(0, -'.mp4'.length);
  let index = 2;
  while (fileExists(`${stem}_${index}.mp4`)) index += 1;
  return `${stem}_${index}.mp4`;
}

// VideoToolbox has no AV1 encoder, so AV1 is always software-encoded.
const CRF: Record<'h264' | 'h265' | 'av1', Record<VideoQuality, string>> = {
  h264: { high: '18', balanced: '23', small: '28' },
  h265: { high: '20', balanced: '25', small: '30' },
  av1: { high: '26', balanced: '34', small: '42' },
};
const VIDEOTOOLBOX_QUALITY: Record<VideoQuality, string> = {
  high: '80',
  balanced: '65',
  small: '50',
};

function createVideoFilter(request: ProcessVideoClipPayload): string {
  const filters: string[] = [];
  if (request.verticalCrop) filters.push('crop=w=ih*(9/16):h=ih:x=(iw-ow)/2:y=0');
  // Only ever downscale; the comma inside min() must be escaped for the filter parser.
  if (request.maxHeight !== null) filters.push(`scale=-2:min(${request.maxHeight}\\,ih)`);
  filters.push('format=yuv420p');
  return filters.join(',');
}

function createVideoEncoderArguments(request: ProcessVideoClipPayload): string[] {
  if (request.mode === 'copy') return ['-c:v', 'copy', '-avoid_negative_ts', 'make_zero'];

  const args = ['-vf', createVideoFilter(request)];
  const hardware = request.hwaccel && request.codec !== 'av1';

  if (request.codec === 'h264') {
    args.push(
      ...(hardware
        ? ['-c:v', 'h264_videotoolbox', '-q:v', VIDEOTOOLBOX_QUALITY[request.quality]]
        : ['-c:v', 'libx264', '-crf', CRF.h264[request.quality]]),
    );
  } else if (request.codec === 'h265') {
    // hvc1 makes the file playable in QuickTime and Apple devices.
    args.push(
      ...(hardware
        ? ['-c:v', 'hevc_videotoolbox', '-q:v', VIDEOTOOLBOX_QUALITY[request.quality]]
        : ['-c:v', 'libx265', '-crf', CRF.h265[request.quality]]),
      '-tag:v',
      'hvc1',
    );
  } else {
    args.push('-c:v', 'libsvtav1', '-crf', CRF.av1[request.quality], '-preset', '8');
  }
  return args;
}

function createAudioArguments(request: ProcessVideoClipPayload): string[] {
  const { enabled, channels, sampleRate } = request.audio;
  if (!enabled) return ['-an'];
  return [
    '-c:a',
    'aac',
    '-ac',
    channels === 'mono' ? '1' : '2',
    '-ar',
    String(sampleRate),
    '-b:a',
    channels === 'mono' ? '96k' : '160k',
  ];
}

export function createFfmpegArguments(options: FfmpegArgumentsOptions): string[] {
  const { request } = options;
  const start = timestampToSeconds(request.startPos) ?? 0;
  const end = timestampToSeconds(request.endPos) ?? start;

  // Never read stdin, never overwrite, and only let ffmpeg open plain local files as input.
  const args: string[] = ['-nostdin', '-n'];

  if (request.mode === 'encode' && request.hwaccel && request.codec !== 'av1') {
    args.push('-hwaccel', 'videotoolbox');
  }

  // -ss before -i seeks without decoding everything before the clip; -t gives an exact length.
  args.push(
    '-ss',
    request.startPos,
    '-protocol_whitelist',
    'file',
    '-i',
    options.sourcePath,
    '-t',
    String(end - start),
    '-map',
    '0:v:0',
  );
  if (request.audio.enabled) args.push('-map', '0:a:0?');
  args.push(
    '-sn',
    '-dn',
    ...createVideoEncoderArguments(request),
    ...createAudioArguments(request),
  );
  args.push('-movflags', '+faststart', options.outputPath);
  return args;
}
