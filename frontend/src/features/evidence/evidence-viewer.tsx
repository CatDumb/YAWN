"use client";

import { useId, useState } from "react";

import { userFacingError } from "../../lib/errors";
import { languageFromDocument, messagesFor } from "../../lib/i18n";
import { getEvidence, type EvidenceItem } from "./api";
import { EvidenceImage } from "./evidence-image";

/** For the manager and HR. Nothing loads before the click, because every view is audited. */
export function EvidenceViewer({ recordId }: { recordId: number }) {
  const copy = messagesFor(languageFromDocument()).evidence;
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<EvidenceItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setItems(null);
    setError(null);
    try {
      setItems((await getEvidence(recordId, copy)).results);
    } catch (reason) {
      setError(userFacingError(reason, copy.loadFailed));
    }
  }

  return (
    <div>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        className="btn btn-sm btn-ghost"
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
        type="button"
      >
        {open ? copy.hideEvidence : copy.viewEvidence}
      </button>
      <div className="mt-2 w-64 max-w-full space-y-3" id={panelId}>
        {!open ? null : error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            <button
              className="btn btn-sm"
              onClick={() => void load()}
              type="button"
            >
              {copy.retry}
            </button>
          </div>
        ) : !items ? (
          <p role="status">{copy.loading}</p>
        ) : items.length === 0 ? (
          <p className="text-sm" role="status">
            {copy.noImages}
          </p>
        ) : (
          <>
            <p className="text-base-content/70 text-xs">{copy.viewsRecorded}</p>
            {items.map((item, index) => (
              <EvidenceImage item={item} key={item.id} number={index + 1} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
