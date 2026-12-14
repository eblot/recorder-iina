export interface TimePayload {
  time: number;
}

export interface FfmpegAvailabilityPayload {
  isInstalled: boolean;
  path: string;
}

export type ClipStatusTone = 'neutral' | 'success' | 'error';

export interface ClipStatusPayload {
  status: boolean;
  message?: string;
  tone?: ClipStatusTone;
  /** File name of the clip that was just written, when an export succeeded. */
  outputName?: string;
}

export interface SourceInfoPayload {
  hasAudio: boolean;
}

/** `copy` trims without re-encoding (fast, cuts on keyframes); `encode` re-encodes the video. */
export type ClipMode = 'copy' | 'encode';
export type VideoCodec = 'h264' | 'h265' | 'av1';
export type VideoQuality = 'best' | 'high' | 'balanced' | 'small' | 'tiny';
/** Encoder effort for software encoders; slower gives smaller files. Ignored by VideoToolbox. */
export type EncodeSpeed = 'fast' | 'medium' | 'slow';

export const VIDEO_QUALITIES: readonly VideoQuality[] = [
  'best',
  'high',
  'balanced',
  'small',
  'tiny',
];

type QualityScale = Record<VideoQuality, number>;

/** CRF per software codec (lower is better); VideoToolbox uses `-q:v` (higher is better). */
export const QUALITY_VALUES: Record<'h264' | 'h265' | 'av1' | 'videotoolbox', QualityScale> = {
  h264: { best: 14, high: 18, balanced: 23, small: 28, tiny: 33 },
  h265: { best: 16, high: 20, balanced: 25, small: 30, tiny: 35 },
  av1: { best: 20, high: 26, balanced: 34, small: 42, tiny: 50 },
  videotoolbox: { best: 92, high: 80, balanced: 65, small: 50, tiny: 35 },
};

/** Whether VideoToolbox is used: it has no AV1 encoder, so AV1 is always software. */
export function usesHardwareEncoder(codec: VideoCodec, hwaccel: boolean): boolean {
  return hwaccel && codec !== 'av1';
}

export function qualityValue(codec: VideoCodec, hardware: boolean, quality: VideoQuality): number {
  return QUALITY_VALUES[hardware ? 'videotoolbox' : codec][quality];
}

/** Maximum output height in pixels; `null` keeps the source size. Never upscales. */
export type MaxHeight = 2160 | 1440 | 1080 | 720 | 480 | null;
/** `none` drops the audio track entirely. */
export type AudioChannels = 'none' | 'mono' | 'stereo';
export type AudioSampleRate = 44100 | 48000;

/** Audio is always encoded as AAC unless `channels` is `none`. */
export interface AudioOptions {
  channels: AudioChannels;
  sampleRate: AudioSampleRate;
}

export interface ProcessVideoClipPayload {
  startPos: string;
  endPos: string;
  mode: ClipMode;
  /** Video options below only apply when `mode` is `encode`. */
  codec: VideoCodec;
  quality: VideoQuality;
  speed: EncodeSpeed;
  maxHeight: MaxHeight;
  hwaccel: boolean;
  verticalCrop: boolean;
  audio: AudioOptions;
}

export interface PluginToWebviewMessages {
  currentTime: TimePayload;
  startTime: TimePayload;
  endTime: TimePayload;
  'is-ffmpeg-installed': FfmpegAvailabilityPayload;
  'ffmpeg-status-out': ClipStatusPayload;
  'source-info': SourceInfoPayload;
}

export interface WebviewToPluginMessages {
  getStartTime: undefined;
  getEndTime: undefined;
  processVideoClip: ProcessVideoClipPayload;
  closeWindow: undefined;
  requestCurrentTime: undefined;
  requestFfmpegCheck: undefined;
  requestSourceInfo: undefined;
}

/**
 * Parses a time typed by the user into whole seconds: `90`, `1:30` and `0:01:30` all mean the
 * same moment. Every component after the first must be below 60. Returns undefined otherwise.
 */
export function parseTimeInput(text: string): number | undefined {
  const parts = text.trim().split(':');
  if (parts.length > 3) return undefined;
  const valid = parts.every((part, index) => (index === 0 ? /^\d{1,6}$/ : /^\d{1,2}$/).test(part));
  if (!valid) return undefined;

  const numbers = parts.map(Number);
  if (numbers.slice(1).some((value) => value > 59)) return undefined;
  return numbers.reduce((total, value) => total * 60 + value, 0);
}

export type MessageName<TMessages> = Extract<keyof TMessages, string>;
