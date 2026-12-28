"use client";

import { useRef } from "react";

import { messagesFor } from "../../lib/i18n";

type Messages = ReturnType<typeof messagesFor>;

export function RejectionForm({
  busy,
  copy,
  common,
  onCancel,
  onConfirm,
  onReasonChange,
  reason,
}: {
  busy: boolean;
  copy: Messages["approvals"];
  common: Messages["common"];
  onCancel: () => void;
  onConfirm: () => void;
  onReasonChange: (reason: string) => void;
  reason: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const presets = [
    copy.presetNotConfirmed,
    copy.presetAway,
    copy.presetNeedsNote,
  ];
  return (
    <div className="min-w-64 space-y-2">
      <div
        aria-label={copy.presetsLabel}
        className="flex flex-col items-start gap-1"
        role="group"
      >
        {presets.map((preset) => (
          <button
            className="btn btn-xs btn-outline h-auto py-1 text-left whitespace-normal"
            disabled={busy}
            key={preset}
            onClick={() => {
              onReasonChange(preset);
              inputRef.current?.focus();
            }}
            type="button"
          >
            {preset}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <label className="w-full">
          <span className="sr-only">{copy.rejectionReason}</span>
          <input
            autoFocus
            className="input input-sm w-full"
            maxLength={500}
            onChange={(event) => onReasonChange(event.target.value)}
            ref={inputRef}
            required
            value={reason}
          />
        </label>
        <button
          className="btn btn-sm btn-error"
          disabled={!reason.trim() || busy}
          onClick={onConfirm}
          type="button"
        >
          {copy.confirmRejection}
        </button>
        <button
          className="btn btn-sm"
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          {common.cancel}
        </button>
      </div>
    </div>
  );
}
