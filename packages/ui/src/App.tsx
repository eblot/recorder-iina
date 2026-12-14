import { CheckCircle, CircleNotch, Play, Stop, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import {
  VIDEO_QUALITIES,
  qualityValue,
  usesHardwareEncoder,
  type AudioChannels,
  type AudioSampleRate,
  type ClipMode,
  type ClipStatusPayload,
  type EncodeSpeed,
  type FfmpegAvailabilityPayload,
  type MaxHeight,
  type SourceInfoPayload,
  type VideoCodec,
  type VideoQuality,
} from '@recorder/contracts';
import { recorderBridge } from './bridge';
import { TimeField } from './TimeField';
import { formatTime, timestampToSeconds } from './time';
import './recorder.css';

const EMPTY_TIME = '00:00:00';

const CODEC_LABELS: Record<VideoCodec, string> = {
  h264: 'H.264',
  h265: 'H.265 (HEVC)',
  av1: 'AV1',
};
const QUALITY_LABELS: Record<VideoQuality, string> = {
  best: 'Best',
  high: 'High',
  balanced: 'Balanced',
  small: 'Small',
  tiny: 'Tiny',
};
const SPEED_LABELS: Record<EncodeSpeed, string> = {
  fast: 'Fast',
  medium: 'Medium',
  slow: 'Slow (smaller file)',
};
const HEIGHT_OPTIONS: { value: MaxHeight; label: string }[] = [
  { value: null, label: 'Original size' },
  { value: 2160, label: '2160p (4K)' },
  { value: 1440, label: '1440p' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
];

interface SelectRowProps<T extends string | number | null> {
  label: string;
  hint?: string;
  value: T;
  options: { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
}

function SelectRow<T extends string | number | null>({
  label,
  hint,
  value,
  options,
  disabled,
  onChange,
}: SelectRowProps<T>) {
  return (
    <label className="option-row">
      <span className="option-copy">
        <strong>{label}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
      <select
        className="select-control"
        aria-label={label}
        value={String(value)}
        disabled={disabled}
        onChange={(event) => {
          const match = options.find((option) => String(option.value) === event.target.value);
          if (match) onChange(match.value);
        }}
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function App() {
  const [startPosition, setStartPosition] = useState(EMPTY_TIME);
  const [endPosition, setEndPosition] = useState('');
  const [availability, setAvailability] = useState<FfmpegAvailabilityPayload>();
  const [clipStatus, setClipStatus] = useState<ClipStatusPayload>();
  const [mode, setMode] = useState<ClipMode>('copy');
  const [codec, setCodec] = useState<VideoCodec>('h264');
  const [quality, setQuality] = useState<VideoQuality>('balanced');
  const [maxHeight, setMaxHeight] = useState<MaxHeight>(null);
  const [hardwareAcceleration, setHardwareAcceleration] = useState(true);
  const [verticalCrop, setVerticalCrop] = useState(false);
  const [speed, setSpeed] = useState<EncodeSpeed>('medium');
  const [sourceInfo, setSourceInfo] = useState<SourceInfoPayload>();
  const [hasExportedClip, setHasExportedClip] = useState(false);
  const [channels, setChannels] = useState<AudioChannels>('stereo');
  const [sampleRate, setSampleRate] = useState<AudioSampleRate>(48_000);

  useEffect(() => {
    const unsubscribe = [
      recorderBridge.subscribe('currentTime', ({ time }) => {
        setStartPosition(formatTime(time));
        setEndPosition('');
        setClipStatus(undefined);
        setHasExportedClip(false);
      }),
      recorderBridge.subscribe('startTime', ({ time }) => {
        setStartPosition(formatTime(time));
        setClipStatus(undefined);
      }),
      recorderBridge.subscribe('endTime', ({ time }) => setEndPosition(formatTime(time))),
      recorderBridge.subscribe('is-ffmpeg-installed', setAvailability),
      recorderBridge.subscribe('source-info', setSourceInfo),
      recorderBridge.subscribe('ffmpeg-status-out', (status) => {
        setClipStatus(status);
        if (status.outputName) setHasExportedClip(true);
      }),
    ];

    recorderBridge.post('requestCurrentTime', undefined);
    recorderBridge.post('requestFfmpegCheck', undefined);
    recorderBridge.post('requestSourceInfo', undefined);

    return () => {
      for (const stopListening of unsubscribe) stopListening();
    };
  }, []);

  const isProcessing = clipStatus?.status === true;
  const startSeconds = timestampToSeconds(startPosition);
  const endSeconds = timestampToSeconds(endPosition);
  const hasValidRange =
    startSeconds !== undefined && endSeconds !== undefined && endSeconds > startSeconds;
  const hasAudio = sourceInfo?.hasAudio !== false;
  const hardware = usesHardwareEncoder(codec, hardwareAcceleration);
  const rangeIsReversed =
    startSeconds !== undefined && endSeconds !== undefined && endSeconds <= startSeconds;
  const canCreateClip = availability?.isInstalled === true && hasValidRange && !isProcessing;

  function captureStartPosition(): void {
    setClipStatus(undefined);
    recorderBridge.post('getStartTime', undefined);
  }

  function captureEndPosition(): void {
    setClipStatus(undefined);
    recorderBridge.post('getEndTime', undefined);
  }

  function createClip(): void {
    if (!canCreateClip) return;
    recorderBridge.post('processVideoClip', {
      startPos: startPosition,
      endPos: endPosition,
      mode,
      codec,
      quality,
      speed,
      maxHeight,
      hwaccel: hardwareAcceleration,
      verticalCrop,
      audio: { channels: hasAudio ? channels : 'none', sampleRate },
    });
  }

  function closeRecorder(): void {
    setEndPosition('');
    setClipStatus(undefined);
    setHasExportedClip(false);
    recorderBridge.post('closeWindow', undefined);
  }

  return (
    <main className="recorder-shell">
      <header className="recorder-heading">
        <p>Recorder</p>
        <h1>Create a clip</h1>
        <span>Mark the moment. Export it cleanly.</span>
      </header>

      <section className="clip-controls" aria-labelledby="clip-range-heading">
        <div className="section-heading">
          <h2 id="clip-range-heading">Clip range</h2>
          <span>Select an end point</span>
        </div>

        <div className="time-grid">
          <TimeField
            label="Start position"
            value={startPosition}
            disabled={!availability?.isInstalled || isProcessing}
            captureLabel="Use the current playback time as the clip start"
            captureTitle="Set clip start"
            captureIcon={<Play size={14} weight="fill" aria-hidden="true" />}
            captureClassName="mark-button mark-button--start"
            onCapture={captureStartPosition}
            onCommit={(seconds) => {
              setStartPosition(formatTime(seconds));
              setClipStatus(undefined);
            }}
          />
          <TimeField
            label="End position"
            value={endPosition}
            disabled={!availability?.isInstalled || isProcessing}
            captureLabel="Use the current playback time as the clip end"
            captureTitle="Set clip end"
            captureIcon={<Stop size={14} weight="fill" aria-hidden="true" />}
            captureClassName="mark-button mark-button--end"
            onCapture={captureEndPosition}
            onCommit={(seconds) => {
              setEndPosition(formatTime(seconds));
              setClipStatus(undefined);
            }}
          />
        </div>

        <p className={`range-help${rangeIsReversed ? ' range-help--error' : ''}`}>
          {rangeIsReversed
            ? 'The end must come after the start.'
            : 'Seek in the video and use the buttons, or type a time such as 1:30 or 0:01:30.'}
        </p>

        <div className="toggle-list" aria-label="Export options">
          <div className="option-row option-row--static">
            <span className="option-copy">
              <strong>Export</strong>
              <small>
                {mode === 'copy'
                  ? 'Instant, no quality loss. The start snaps to the nearest keyframe.'
                  : 'Frame-accurate. Slower, as the video is re-encoded.'}
              </small>
            </span>
            <span className="segmented" role="group" aria-label="Export mode">
              <button
                type="button"
                aria-pressed={mode === 'copy'}
                disabled={isProcessing}
                onClick={() => setMode('copy')}
              >
                Fast copy
              </button>
              <button
                type="button"
                aria-pressed={mode === 'encode'}
                disabled={isProcessing}
                onClick={() => setMode('encode')}
              >
                Re-encode
              </button>
            </span>
          </div>

          {mode === 'encode' ? (
            <>
              <SelectRow
                label="Video codec"
                value={codec}
                options={(Object.keys(CODEC_LABELS) as VideoCodec[]).map((value) => ({
                  value,
                  label: CODEC_LABELS[value],
                }))}
                disabled={isProcessing}
                onChange={setCodec}
              />
              <SelectRow
                label="Quality"
                hint={hardware ? 'q: higher is better.' : 'CRF: lower is better.'}
                value={quality}
                options={VIDEO_QUALITIES.map((value) => ({
                  value,
                  label: `${QUALITY_LABELS[value]} (${hardware ? 'q' : 'CRF'} ${qualityValue(codec, hardware, value)})`,
                }))}
                disabled={isProcessing}
                onChange={setQuality}
              />
              <SelectRow
                label="Speed"
                hint={
                  hardware
                    ? 'Not used by hardware encoding.'
                    : 'Slower takes longer for a smaller file.'
                }
                value={speed}
                options={(Object.keys(SPEED_LABELS) as EncodeSpeed[]).map((value) => ({
                  value,
                  label: SPEED_LABELS[value],
                }))}
                disabled={isProcessing || hardware}
                onChange={setSpeed}
              />
              <SelectRow
                label="Resize"
                hint="Only shrinks, never enlarges."
                value={maxHeight}
                options={HEIGHT_OPTIONS}
                disabled={isProcessing}
                onChange={setMaxHeight}
              />

              <label className="option-row">
                <span className="option-copy">
                  <strong>Hardware acceleration</strong>
                  <small>
                    {codec === 'av1' ? 'Not available for AV1.' : 'Export with Apple VideoToolbox.'}
                  </small>
                </span>
                <span className="switch-control">
                  <input
                    type="checkbox"
                    aria-label="Use hardware acceleration"
                    checked={hardwareAcceleration && codec !== 'av1'}
                    onChange={(event) => setHardwareAcceleration(event.target.checked)}
                    disabled={isProcessing || codec === 'av1'}
                  />
                  <span aria-hidden="true" />
                </span>
              </label>

              <label className="option-row">
                <span className="option-copy">
                  <strong>Vertical crop</strong>
                  <small>Center the video in a 9:16 frame.</small>
                </span>
                <span className="switch-control">
                  <input
                    type="checkbox"
                    aria-label="Create a vertical crop"
                    checked={verticalCrop}
                    onChange={(event) => setVerticalCrop(event.target.checked)}
                    disabled={isProcessing}
                  />
                  <span aria-hidden="true" />
                </span>
              </label>
            </>
          ) : null}

          {hasAudio ? (
            <>
              <SelectRow
                label="Audio channels"
                hint={channels === 'none' ? 'The clip will be silent.' : 'Encoded as AAC.'}
                value={channels}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'mono', label: 'Mono' },
                  { value: 'stereo', label: 'Stereo' },
                ]}
                disabled={isProcessing}
                onChange={setChannels}
              />
              {channels !== 'none' ? (
                <SelectRow
                  label="Sample rate"
                  value={sampleRate}
                  options={[
                    { value: 48_000, label: '48 kHz' },
                    { value: 44_100, label: '44.1 kHz' },
                  ]}
                  disabled={isProcessing}
                  onChange={setSampleRate}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      <div className="action-grid">
        <button
          type="button"
          className="primary-button"
          onClick={createClip}
          disabled={!canCreateClip}
        >
          {isProcessing ? <CircleNotch className="spin" size={16} aria-hidden="true" /> : null}
          {isProcessing ? 'Creating…' : hasExportedClip ? 'Replace clip' : 'Create clip'}
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={closeRecorder}
          disabled={isProcessing}
        >
          Close
        </button>
      </div>

      {clipStatus?.message ? (
        <p
          className={`clip-feedback clip-feedback--${clipStatus.tone ?? 'neutral'}`}
          aria-live="polite"
        >
          {clipStatus.message}
        </p>
      ) : null}

      <div
        className={`dependency-status dependency-status--${
          availability?.isInstalled ? 'available' : availability ? 'missing' : 'checking'
        }`}
        aria-live="polite"
      >
        {availability?.isInstalled ? (
          <CheckCircle size={16} weight="fill" aria-hidden="true" />
        ) : availability ? (
          <WarningCircle size={16} weight="fill" aria-hidden="true" />
        ) : (
          <CircleNotch className="spin" size={16} aria-hidden="true" />
        )}
        <span>
          {availability?.isInstalled
            ? 'FFmpeg available'
            : availability
              ? 'FFmpeg unavailable'
              : 'Checking FFmpeg'}
        </span>
      </div>
    </main>
  );
}
