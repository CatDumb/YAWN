"use client";

import { useId, useState } from "react";

import { userFacingError } from "../../lib/errors";
import { languageFromDocument, messagesFor } from "../../lib/i18n";
import { getClaimEndorsements, type Endorsement } from "./api";
import { EndorsementList } from "./endorsement-list";

/** Read-only view for the manager who owns the approval. Loads only when opened. */
export function EndorsementSummary({ claimId }: { claimId: number }) {
  const messages = messagesFor(languageFromDocument());
  const copy = messages.endorsements;
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [endorsements, setEndorsements] = useState<Endorsement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    setOpen(!open);
    if (open) return;
    setEndorsements(null);
    setError(null);
    getClaimEndorsements(claimId, copy.loadFailed)
      .then(setEndorsements)
      .catch((reason) => setError(userFacingError(reason, copy.loadFailed)));
  }

  return (
    <div>
      <button
        aria-controls={contentId}
        aria-expanded={open}
        className="btn btn-sm btn-ghost"
        onClick={toggle}
        type="button"
      >
        {open ? copy.hideSummary : copy.viewSummary}
      </button>
      <div className="mt-2 min-w-64 space-y-2" hidden={!open} id={contentId}>
        <p className="text-base-content/70 text-sm">{copy.managerIntro}</p>
        {error ? (
          <p className="text-error text-sm" role="alert">
            {error}
          </p>
        ) : !endorsements ? (
          <span
            aria-label={messages.common.loading}
            className="loading loading-spinner loading-sm"
            role="status"
          />
        ) : endorsements.length ? (
          <EndorsementList endorsements={endorsements} />
        ) : (
          <p className="text-sm" role="status">
            {copy.summaryEmpty}
          </p>
        )}
      </div>
    </div>
  );
}
