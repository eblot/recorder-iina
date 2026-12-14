import { useState, type ReactNode } from 'react';
import { parseTimeInput } from '@recorder/contracts';

interface TimeFieldProps {
  label: string;
  /** Formatted `HH:MM:SS`, or an empty string when no time is set yet. */
  value: string;
  disabled: boolean;
  captureLabel: string;
  captureTitle: string;
  captureIcon: ReactNode;
  captureClassName: string;
  onCapture: () => void;
  /** Called with whole seconds when the user types a valid time. */
  onCommit: (seconds: number) => void;
}

/** A time that can be typed (`90`, `1:30`, `0:01:30`) or captured from the playhead. */
export function TimeField({
  label,
  value,
  disabled,
  captureLabel,
  captureTitle,
  captureIcon,
  captureClassName,
  onCapture,
  onCommit,
}: TimeFieldProps) {
  const [draft, setDraft] = useState<string>();

  function commit(): void {
    if (draft === undefined) return;
    const seconds = parseTimeInput(draft);
    if (seconds !== undefined) onCommit(seconds);
    setDraft(undefined);
  }

  return (
    <div className="time-field time-field--action">
      <label>
        <span>{label}</span>
        <input
          type="text"
          className="time-input"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder="—:—:—"
          aria-label={`${label}, as hours:minutes:seconds`}
          value={draft ?? value}
          disabled={disabled}
          aria-invalid={draft !== undefined && parseTimeInput(draft) === undefined}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              setDraft(undefined);
              event.currentTarget.blur();
            }
          }}
        />
      </label>
      <button
        type="button"
        className={captureClassName}
        onClick={onCapture}
        disabled={disabled}
        aria-label={captureLabel}
        title={captureTitle}
      >
        {captureIcon}
      </button>
    </div>
  );
}
