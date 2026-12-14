import {
  VIDEO_QUALITIES,
  qualityValue,
  usesHardwareEncoder,
  type AudioChannels,
  type AudioSampleRate,
  type EncodeSpeed,
  type MaxHeight,
  type ProcessVideoClipPayload,
  type VideoCodec,
} from '@recorder/contracts';

export const FFMPEG_FALLBACK_PATHS = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] as const;

const CLIP_MODES: readonly string[] = ['copy', 'encode'];
const VIDEO_CODECS: readonly VideoCodec[] = ['h264', 'h265', 'av1'];
const ENCODE_SPEEDS: readonly EncodeSpeed[] = ['fast', 'medium', 'slow'];
const MAX_HEIGHTS: readonly MaxHeight[] = [2160, 1440, 1080, 720, 480, null];
const AUDIO_CHANNELS: readonly AudioChannels[] = ['none', 'mono', 'stereo'];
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

// eslint-disable-next-line no-control-regex -- control characters are exactly what we reject
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MAX_PATH_LENGTH = 1_024;

/**
 * Strict check applied to every path that reaches ffmpeg or `mv`: absolute, bounded, free of
 * control characters (NUL, newlines...), and made of plain segments (no empty, `.` or `..`).
 */
export function isSafeAbsolutePath(path: string): boolean {
  if (typeof path !== 'string' || path.length < 2 || path.length > MAX_PATH_LENGTH) return false;
  if (!path.startsWith('/') || CONTROL_CHARACTERS.test(path)) return false;
  return path
    .slice(1)
    .split('/')
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export function isLocalSourcePath(sourcePath: string): boolean {
  return isSafeAbsolutePath(sourcePath) && !sourcePath.includes('://');
}

function splitPath(path: string): { directory: string; name: string } {
  const slash = path.lastIndexOf('/');
  return { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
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
    isOneOf(ENCODE_SPEEDS, payload.speed) &&
    isOneOf(MAX_HEIGHTS, payload.maxHeight) &&
    typeof payload.hwaccel === 'boolean' &&
    typeof payload.verticalCrop === 'boolean' &&
    typeof audio === 'object' &&
    audio !== null &&
    isOneOf(AUDIO_CHANNELS, audio.channels) &&
    isOneOf(AUDIO_SAMPLE_RATES, audio.sampleRate)
  );
}

/** The clip always lives next to its source and is named after the source file itself. */
export function createClipOutputPath(sourcePath: string): string {
  const { directory, name } = splitPath(sourcePath);
  const lastDot = name.lastIndexOf('.');
  const basename = (lastDot > 0 ? name.slice(0, lastDot) : name).trim() || 'clip';
  return `${directory}${basename}_clip.mp4`;
}

export function createAvailableClipOutputPath(
  sourcePath: string,
  fileExists: (path: string) => boolean,
): string {
  const preferredPath = createClipOutputPath(sourcePath);
  if (!fileExists(preferredPath)) return preferredPath;

  const stem = preferredPath.slice(0, -'.mp4'.length);
  let index = 2;
  while (fileExists(`${stem}_${index}.mp4`)) index += 1;
  return `${stem}_${index}.mp4`;
}

const X26X_PRESET: Record<EncodeSpeed, string> = { fast: 'fast', medium: 'medium', slow: 'slow' };
const SVTAV1_PRESET: Record<EncodeSpeed, string> = { fast: '10', medium: '8', slow: '6' };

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
  const hardware = usesHardwareEncoder(request.codec, request.hwaccel);
  const value = String(qualityValue(request.codec, hardware, request.quality));

  if (request.codec === 'h264') {
    args.push(
      ...(hardware
        ? ['-c:v', 'h264_videotoolbox', '-q:v', value]
        : ['-c:v', 'libx264', '-crf', value, '-preset', X26X_PRESET[request.speed]]),
    );
  } else if (request.codec === 'h265') {
    // hvc1 makes the file playable in QuickTime and Apple devices.
    args.push(
      ...(hardware
        ? ['-c:v', 'hevc_videotoolbox', '-q:v', value]
        : ['-c:v', 'libx265', '-crf', value, '-preset', X26X_PRESET[request.speed]]),
      '-tag:v',
      'hvc1',
    );
  } else {
    args.push('-c:v', 'libsvtav1', '-crf', value, '-preset', SVTAV1_PRESET[request.speed]);
  }
  return args;
}

function createAudioArguments(request: ProcessVideoClipPayload): string[] {
  const { channels, sampleRate } = request.audio;
  if (channels === 'none') return ['-an'];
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

// Temp files are hidden, end in `.partial-<16 hex>.mp4`, and live next to the final clip.
const TEMP_NAME = /^\.[^/]+\.partial-[0-9a-f]{16}\.mp4$/;
const CLIP_NAME = /^[^/]+_clip(?:_[0-9]+)?\.mp4$/;

export function randomHex(length = 16): string {
  let result = '';
  while (result.length < length) result += Math.floor(Math.random() * 16).toString(16);
  return result;
}

/** True only for a path this plugin could have generated as a temporary export file. */
export function isTempOutputPath(path: string): boolean {
  return isSafeAbsolutePath(path) && TEMP_NAME.test(splitPath(path).name);
}

/**
 * A hidden, unpredictable, not-yet-existing sibling of the final clip. ffmpeg writes here and the
 * result is moved into place only once it has succeeded, so a failed export never damages a
 * previous clip. The random suffix stops anyone pre-planting a symlink under the temp name.
 */
export function createTempOutputPath(
  outputPath: string,
  fileExists: (path: string) => boolean,
  random: () => string = randomHex,
): string {
  const { directory, name } = splitPath(outputPath);
  const stem = name.slice(0, -'.mp4'.length);

  for (;;) {
    const candidate = `${directory}.${stem}.partial-${random()}.mp4`;
    if (!fileExists(candidate)) return candidate;
  }
}

/**
 * The only way `mv` is ever invoked. Returns undefined, so nothing runs, unless both paths are
 * safe, sit in the same directory and have exactly the shape this plugin generates. The flag is
 * one of two fixed literals, and `--` ends option parsing.
 */
export function createMoveArguments(
  tempPath: string,
  outputPath: string,
  replacing: boolean,
): string[] | undefined {
  if (!isTempOutputPath(tempPath) || !isSafeAbsolutePath(outputPath)) return undefined;
  const temp = splitPath(tempPath);
  const output = splitPath(outputPath);
  if (temp.directory !== output.directory || !CLIP_NAME.test(output.name)) return undefined;
  // The temp file must belong to exactly this clip: `.<clip stem>.partial-<16 hex>.mp4`.
  const tempPrefix = `.${output.name.slice(0, -'.mp4'.length)}.partial-`;
  if (
    !temp.name.startsWith(tempPrefix) ||
    !/^[0-9a-f]{16}\.mp4$/.test(temp.name.slice(tempPrefix.length))
  ) {
    return undefined;
  }
  return [replacing ? '-f' : '-n', '--', tempPath, outputPath];
}

export function createFfmpegArguments(options: FfmpegArgumentsOptions): string[] {
  const { request } = options;
  const start = timestampToSeconds(request.startPos) ?? 0;
  const end = timestampToSeconds(request.endPos) ?? start;

  // Never read stdin, never overwrite (the output is always a fresh temporary file), and only
  // let ffmpeg open plain local files as input.
  const args: string[] = ['-nostdin', '-n'];

  if (request.mode === 'encode' && usesHardwareEncoder(request.codec, request.hwaccel)) {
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
  if (request.audio.channels !== 'none') args.push('-map', '0:a:0?');
  args.push(
    '-sn',
    '-dn',
    ...createVideoEncoderArguments(request),
    ...createAudioArguments(request),
  );
  args.push('-movflags', '+faststart', options.outputPath);
  return args;
}
