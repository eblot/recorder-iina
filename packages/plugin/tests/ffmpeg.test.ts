import { parseTimeInput, type ProcessVideoClipPayload } from '@recorder/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  createAvailableClipOutputPath,
  createClipOutputPath,
  createFfmpegArguments,
  createMoveArguments,
  createTempOutputPath,
  isSafeAbsolutePath,
  isTempOutputPath,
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
    expect(createClipOutputPath('/Users/example/Movies/demo.mp4')).toBe(
      '/Users/example/Movies/demo_clip.mp4',
    );
  });

  it('supports filenames without an extension', () => {
    expect(createClipOutputPath('/Movies/demo')).toBe('/Movies/demo_clip.mp4');
  });

  it('adds a numeric suffix instead of overwriting an existing clip', () => {
    const existingPaths = new Set([
      '/Users/example/Movies/demo_clip.mp4',
      '/Users/example/Movies/demo_clip_2.mp4',
    ]);

    expect(
      createAvailableClipOutputPath('/Users/example/Movies/demo.mp4', (path) =>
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
  speed: 'medium',
  maxHeight: null,
  hwaccel: false,
  verticalCrop: false,
  audio: { channels: 'stereo', sampleRate: 48_000 },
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

  it('accepts every quality level and silent audio', () => {
    for (const quality of ['best', 'high', 'balanced', 'small', 'tiny'] as const) {
      expect(isProcessVideoClipPayload({ ...baseRequest, quality })).toBe(true);
    }
    expect(
      isProcessVideoClipPayload({
        ...baseRequest,
        audio: { channels: 'none', sampleRate: 48_000 },
      }),
    ).toBe(true);
  });

  it.each([
    ['unknown codec', { codec: 'x264' }],
    ['unknown quality', { quality: 'ultra' }],
    ['unsupported height', { maxHeight: 999 }],
    ['unknown mode', { mode: 'stream' }],
    ['bad channels', { audio: { channels: '5.1', sampleRate: 48_000 } }],
    ['bad sample rate', { audio: { channels: 'mono', sampleRate: 8_000 } }],
    ['unknown speed', { speed: 'ludicrous' }],
    ['old quality name', { quality: 'ultra' }],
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

describe('isSafeAbsolutePath', () => {
  it('accepts ordinary absolute paths, including spaces and unicode', () => {
    expect(isSafeAbsolutePath('/Users/me/Movies/My Film (2024) – été.mp4')).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['root only', '/'],
    ['relative', 'Movies/demo.mp4'],
    ['option-like', '-rf'],
    ['parent segment', '/Movies/../etc/passwd'],
    ['dot segment', '/Movies/./demo.mp4'],
    ['empty segment', '/Movies//demo.mp4'],
    ['trailing slash', '/Movies/'],
    ['newline', '/Movies/demo\n.mp4'],
    ['carriage return', '/Movies/demo\r.mp4'],
    ['NUL', '/Movies/demo\u0000.mp4'],
    ['tab', '/Movies/de\tmo.mp4'],
    ['escape', '/Movies/\u001b[31mdemo.mp4'],
    ['too long', `/${'a'.repeat(2_000)}`],
  ])('rejects %s', (_name, path) => {
    expect(isSafeAbsolutePath(path)).toBe(false);
  });
});

describe('createTempOutputPath', () => {
  it('puts a hidden, unpredictable temporary file next to the final clip', () => {
    const path = createTempOutputPath('/Movies/demo_clip.mp4', () => false);
    expect(path).toMatch(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/);
    expect(isTempOutputPath(path)).toBe(true);
  });

  it('uses a different suffix each time', () => {
    const names = new Set(
      Array.from({ length: 20 }, () => createTempOutputPath('/Movies/demo_clip.mp4', () => false)),
    );
    expect(names.size).toBe(20);
  });

  it('never reuses an existing file', () => {
    const suffixes = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'];
    const existing = new Set([
      '/Movies/.demo_clip.partial-aaaaaaaaaaaaaaaa.mp4',
      '/Movies/.demo_clip.partial-bbbbbbbbbbbbbbbb.mp4',
    ]);
    expect(
      createTempOutputPath(
        '/Movies/demo_clip.mp4',
        (path) => existing.has(path),
        () => suffixes.shift() ?? '',
      ),
    ).toBe('/Movies/.demo_clip.partial-cccccccccccccccc.mp4');
  });
});

describe('isTempOutputPath', () => {
  it("only recognises this plugin's temp files", () => {
    expect(isTempOutputPath('/Movies/.demo_clip.partial-0123456789abcdef.mp4')).toBe(true);
    expect(isTempOutputPath('/Movies/demo.mp4')).toBe(false);
    expect(isTempOutputPath('/Movies/demo_clip.mp4')).toBe(false);
    expect(isTempOutputPath('/Movies/.demo_clip.partial-XYZ.mp4')).toBe(false);
    expect(isTempOutputPath('/Movies/.demo_clip.partial-0123456789abcdef.mp4/../x')).toBe(false);
    expect(isTempOutputPath('/Users/me/.zshrc')).toBe(false);
  });
});

describe('createMoveArguments', () => {
  const temp = '/Movies/.demo_clip.partial-0123456789abcdef.mp4';

  it('builds fixed arguments with -- before the paths', () => {
    expect(createMoveArguments(temp, '/Movies/demo_clip.mp4', false)).toEqual([
      '-n',
      '--',
      temp,
      '/Movies/demo_clip.mp4',
    ]);
    expect(createMoveArguments(temp, '/Movies/demo_clip.mp4', true)?.[0]).toBe('-f');
  });

  it('accepts a numbered clip name', () => {
    expect(
      createMoveArguments(
        '/Movies/.demo_clip_2.partial-0123456789abcdef.mp4',
        '/Movies/demo_clip_2.mp4',
        false,
      ),
    ).toBeDefined();
  });

  it.each([
    ['source is not a temp file', '/Movies/demo.mp4', '/Movies/demo_clip.mp4'],
    ['destination is not a clip name', temp, '/Movies/demo.mp4'],
    ['destination is a dotfile target', temp, '/Users/me/.zshrc'],
    ['different directories', temp, '/Elsewhere/demo_clip.mp4'],
    ['destination traversal', temp, '/Movies/../etc/demo_clip.mp4'],
    [
      'temp for another clip',
      '/Movies/.other_clip.partial-0123456789abcdef.mp4',
      '/Movies/demo_clip.mp4',
    ],
    ['newline in destination', temp, '/Movies/demo\n_clip.mp4'],
    ['relative destination', temp, 'demo_clip.mp4'],
    ['option-like destination', temp, '-f_clip.mp4'],
    [
      'non-hex temp suffix',
      '/Movies/.demo_clip.partial-ZZZZZZZZZZZZZZZZ.mp4',
      '/Movies/demo_clip.mp4',
    ],
  ])('refuses when %s', (_name, tempPath, outputPath) => {
    expect(createMoveArguments(tempPath, outputPath, false)).toBeUndefined();
    expect(createMoveArguments(tempPath, outputPath, true)).toBeUndefined();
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

  it('maps the five quality levels to strictly increasing CRF values', () => {
    for (const codec of ['h264', 'h265', 'av1'] as const) {
      const values = (['best', 'high', 'balanced', 'small', 'tiny'] as const).map((quality) => {
        const args = buildArgs({ codec, quality });
        return Number(args[args.indexOf('-crf') + 1]);
      });
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(new Set(values).size).toBe(5);
    }
  });

  it('uses a higher VideoToolbox q value for better quality', () => {
    const q = (quality: ProcessVideoClipPayload['quality']): number => {
      const args = buildArgs({ hwaccel: true, quality });
      return Number(args[args.indexOf('-q:v') + 1]);
    };
    expect(q('best')).toBeGreaterThan(q('balanced'));
    expect(q('balanced')).toBeGreaterThan(q('tiny'));
  });

  it('maps the speed setting to encoder presets and ignores it for hardware', () => {
    const preset = (args: string[]): string | undefined => args[args.indexOf('-preset') + 1];
    expect(preset(buildArgs({ speed: 'fast' }))).toBe('fast');
    expect(preset(buildArgs({ speed: 'slow' }))).toBe('slow');
    expect(preset(buildArgs({ codec: 'h265', speed: 'slow' }))).toBe('slow');
    expect(preset(buildArgs({ codec: 'av1', speed: 'fast' }))).toBe('10');
    expect(preset(buildArgs({ codec: 'av1', speed: 'slow' }))).toBe('6');
    expect(buildArgs({ hwaccel: true, speed: 'slow' })).not.toContain('-preset');
  });

  it('never lets ffmpeg overwrite its output', () => {
    expect(buildArgs().slice(0, 2)).toEqual(['-nostdin', '-n']);
    expect(buildArgs()).not.toContain('-y');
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
      audio: { channels: 'mono', sampleRate: 44_100 },
    });
    expect(mono).toEqual(expect.arrayContaining(['-c:a', 'aac', '-ac', '1', '-ar', '44100']));
  });

  it('drops audio entirely when the channel count is none', () => {
    const args = buildArgs({ audio: { channels: 'none', sampleRate: 48_000 } });
    expect(args).toContain('-an');
    expect(args).not.toContain('-c:a');
    expect(args).not.toContain('0:a:0?');
  });
});

describe('parseTimeInput', () => {
  it.each([
    ['90', 90],
    ['1:30', 90],
    ['0:01:30', 90],
    ['00:01:30', 90],
    ['1:02:03', 3_723],
    ['  0:05  ', 5],
    ['0', 0],
    ['125:00', 7_500],
  ])('reads %s as %i seconds', (text, seconds) => {
    expect(parseTimeInput(text)).toBe(seconds);
  });

  it.each([
    [''],
    ['abc'],
    ['1:60'],
    ['1:2:60'],
    ['1:2:3:4'],
    ['-5'],
    ['1.5'],
    ['1:'],
    [':30'],
    ['1:030'],
    ['9999999'],
    ['0x10'],
    ['1e3'],
  ])('rejects "%s"', (text) => {
    expect(parseTimeInput(text)).toBeUndefined();
  });
});
