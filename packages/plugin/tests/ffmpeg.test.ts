import type { ProcessVideoClipPayload } from '@recorder/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  createAvailableClipOutputPath,
  createClipOutputPath,
  createFfmpegArguments,
  isLocalSourcePath,
  isProcessVideoClipPayload,
  isValidClipRange,
  resolveFfmpegPath,
} from '../src/ffmpeg';

describe('resolveFfmpegPath', () => {
  it('prefers a configured executable path', () => {
    const fileInPath = vi.fn((path: string) => path === '/custom/bin/ffmpeg');

    expect(resolveFfmpegPath('  /custom/bin/ffmpeg  ', fileInPath)).toBe('/custom/bin/ffmpeg');
    expect(fileInPath).toHaveBeenCalledTimes(1);
  });

  it('falls back to the Apple Silicon Homebrew path', () => {
    const fileInPath = vi.fn((path: string) => path === '/opt/homebrew/bin/ffmpeg');

    expect(resolveFfmpegPath('', fileInPath)).toBe('/opt/homebrew/bin/ffmpeg');
  });

  it('returns undefined when no executable exists', () => {
    expect(resolveFfmpegPath(undefined, () => false)).toBeUndefined();
  });
});

describe('clip input and output paths', () => {
  it('accepts local files and rejects remote media URLs', () => {
    expect(isLocalSourcePath('/Users/example/Movies/demo.mp4')).toBe(true);
    expect(isLocalSourcePath('https://example.com/demo.mp4')).toBe(false);
    expect(isLocalSourcePath('-f')).toBe(false);
    expect(isLocalSourcePath('relative/demo.mp4')).toBe(false);
  });

  it('requires the end timestamp to follow the start timestamp', () => {
    expect(isValidClipRange('00:01:10', '00:01:25')).toBe(true);
    expect(isValidClipRange('00:01:25', '00:01:10')).toBe(false);
    expect(isValidClipRange('invalid', '00:01:25')).toBe(false);
  });

  it('places the clip beside the source file', () => {
    expect(createClipOutputPath('/Users/example/Movies/demo.mp4', 'demo.mp4')).toBe(
      '/Users/example/Movies/demo_clip.mp4',
    );
  });

  it('supports filenames without an extension', () => {
    expect(createClipOutputPath('demo', 'demo')).toBe('demo_clip.mp4');
  });

  it('adds a numeric suffix instead of overwriting an existing clip', () => {
    const existingPaths = new Set([
      '/Users/example/Movies/demo_clip.mp4',
      '/Users/example/Movies/demo_clip_2.mp4',
    ]);

    expect(
      createAvailableClipOutputPath('/Users/example/Movies/demo.mp4', 'demo.mp4', (path) =>
        existingPaths.has(path),
      ),
    ).toBe('/Users/example/Movies/demo_clip_3.mp4');
  });
});

const baseRequest: ProcessVideoClipPayload = {
  startPos: '00:01:10',
  endPos: '00:01:25',
  mode: 'encode',
  codec: 'h264',
  quality: 'balanced',
  maxHeight: null,
  hwaccel: false,
  verticalCrop: false,
  audio: { enabled: true, channels: 'stereo', sampleRate: 48_000 },
};

function buildArgs(overrides: Partial<ProcessVideoClipPayload> = {}): string[] {
  return createFfmpegArguments({
    sourcePath: '/Movies/demo.mp4',
    outputPath: '/Movies/demo_clip.mp4',
    request: { ...baseRequest, ...overrides },
  });
}

describe('isProcessVideoClipPayload', () => {
  it('accepts a complete request', () => {
    expect(isProcessVideoClipPayload(baseRequest)).toBe(true);
  });

  it.each([
    ['unknown codec', { codec: 'x264' }],
    ['unknown quality', { quality: 'ultra' }],
    ['unsupported height', { maxHeight: 999 }],
    ['unknown mode', { mode: 'stream' }],
    ['bad channels', { audio: { enabled: true, channels: '5.1', sampleRate: 48_000 } }],
    ['bad sample rate', { audio: { enabled: true, channels: 'mono', sampleRate: 8_000 } }],
    ['missing audio', { audio: undefined }],
    ['reversed range', { startPos: '00:02:00' }],
  ])('rejects %s', (_name, overrides) => {
    expect(isProcessVideoClipPayload({ ...baseRequest, ...overrides })).toBe(false);
  });

  it('rejects non-objects', () => {
    expect(isProcessVideoClipPayload(null)).toBe(false);
    expect(isProcessVideoClipPayload('clip')).toBe(false);
  });
});

describe('createFfmpegArguments', () => {
  it('seeks before the input and uses an exact duration', () => {
    const args = buildArgs();
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args.slice(args.indexOf('-t'), args.indexOf('-t') + 2)).toEqual(['-t', '15']);
    expect(args.slice(0, 2)).toEqual(['-nostdin', '-n']);
    expect(args).toContain('-protocol_whitelist');
    expect(args.at(-1)).toBe('/Movies/demo_clip.mp4');
  });

  it('copies the video without re-encoding in fast copy mode', () => {
    const args = buildArgs({ mode: 'copy', codec: 'av1', maxHeight: 480, hwaccel: true });
    expect(args).toContain('copy');
    expect(args).not.toContain('-vf');
    expect(args).not.toContain('-hwaccel');
    expect(args).not.toContain('libsvtav1');
  });

  it.each([
    ['h264', false, 'libx264'],
    ['h264', true, 'h264_videotoolbox'],
    ['h265', false, 'libx265'],
    ['h265', true, 'hevc_videotoolbox'],
    ['av1', false, 'libsvtav1'],
    ['av1', true, 'libsvtav1'],
  ] as const)('encodes %s (hardware: %s) with %s', (codec, hwaccel, encoder) => {
    const args = buildArgs({ codec, hwaccel });
    expect(args[args.indexOf('-c:v') + 1]).toBe(encoder);
    expect(args.includes('-hwaccel')).toBe(hwaccel && codec !== 'av1');
  });

  it('tags HEVC as hvc1 so QuickTime can play it', () => {
    expect(buildArgs({ codec: 'h265' })).toEqual(expect.arrayContaining(['-tag:v', 'hvc1']));
  });

  it('maps quality presets to different CRF values', () => {
    const crf = (quality: ProcessVideoClipPayload['quality']): string => {
      const args = buildArgs({ quality });
      return args[args.indexOf('-crf') + 1] ?? '';
    };
    expect(Number(crf('high'))).toBeLessThan(Number(crf('balanced')));
    expect(Number(crf('balanced'))).toBeLessThan(Number(crf('small')));
  });

  it('only downscales, and crops before scaling', () => {
    const filter = (args: string[]): string => args[args.indexOf('-vf') + 1] ?? '';
    expect(filter(buildArgs({ maxHeight: 720 }))).toBe('scale=-2:min(720\\,ih),format=yuv420p');
    expect(filter(buildArgs({ maxHeight: 480, verticalCrop: true }))).toBe(
      'crop=w=ih*(9/16):h=ih:x=(iw-ow)/2:y=0,scale=-2:min(480\\,ih),format=yuv420p',
    );
    expect(filter(buildArgs())).toBe('format=yuv420p');
  });

  it('always encodes enabled audio as AAC with the chosen layout', () => {
    const stereo = buildArgs();
    expect(stereo).toEqual(
      expect.arrayContaining(['-c:a', 'aac', '-ac', '2', '-ar', '48000', '-map', '0:a:0?']),
    );

    const mono = buildArgs({
      mode: 'copy',
      audio: { enabled: true, channels: 'mono', sampleRate: 44_100 },
    });
    expect(mono).toEqual(expect.arrayContaining(['-c:a', 'aac', '-ac', '1', '-ar', '44100']));
  });

  it('drops audio entirely when sound is off', () => {
    const args = buildArgs({ audio: { enabled: false, channels: 'stereo', sampleRate: 48_000 } });
    expect(args).toContain('-an');
    expect(args).not.toContain('-c:a');
    expect(args).not.toContain('0:a:0?');
  });
});
