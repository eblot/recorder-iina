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
}

/** `copy` trims without re-encoding (fast, cuts on keyframes); `encode` re-encodes the video. */
export type ClipMode = 'copy' | 'encode';
export type VideoCodec = 'h264' | 'h265' | 'av1';
export type VideoQuality = 'high' | 'balanced' | 'small';
/** Maximum output height in pixels; `null` keeps the source size. Never upscales. */
export type MaxHeight = 2160 | 1440 | 1080 | 720 | 480 | null;
export type AudioChannels = 'stereo' | 'mono';
export type AudioSampleRate = 44100 | 48000;

/** Audio is always encoded as AAC when enabled. */
export interface AudioOptions {
  enabled: boolean;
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
  maxHeight: MaxHeight;
  hwaccel: boolean;
  verticalCrop: boolean;
  audio: AudioOptions;
}

export interface PluginToWebviewMessages {
  currentTime: TimePayload;
  endTime: TimePayload;
  'is-ffmpeg-installed': FfmpegAvailabilityPayload;
  'ffmpeg-status-out': ClipStatusPayload;
}

export interface WebviewToPluginMessages {
  getEndTime: undefined;
  processVideoClip: ProcessVideoClipPayload;
  closeWindow: undefined;
  requestCurrentTime: undefined;
  requestFfmpegCheck: undefined;
}

export type MessageName<TMessages> = Extract<keyof TMessages, string>;
