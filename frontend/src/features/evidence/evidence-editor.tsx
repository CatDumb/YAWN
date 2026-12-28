"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import {
  getEvidence,
  IMAGE_TYPES,
  MAX_IMAGES,
  removeEvidence,
  uploadEvidence,
  type EvidencePage,
} from "./api";
import { EvidenceImage } from "./evidence-image";
import { WebcamCapture } from "./webcam-capture";

type Props = {
  /** Missing until the record has been saved once. */
  recordId?: number;
  /** The form blocks saving meanwhile, or a submission would discard the upload. */
  onBusyChange: (busy: boolean) => void;
  /** The form refuses to save meanwhile, or the photo would be lost without a word. */
  onPhotoPendingChange: (pending: boolean) => void;
  onSaveDraft: () => void;
  saving: boolean;
};

/** The owner's evidence section inside the record form. */
export function EvidenceEditor({
  recordId,
  onBusyChange,
  onPhotoPendingChange,
  onSaveDraft,
  saving,
}: Props) {
  const copy = messagesFor(languageFromDocument()).evidence;
  const [page, setPage] = useState<EvidencePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const cameraButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(() => {
    if (!recordId) return;
    void getEvidence(recordId, copy)
      .then((loaded) => {
        setPage(loaded);
        setError(null);
      })
      .catch((reason) => setError(userFacingError(reason, copy.loadFailed)));
  }, [copy, recordId]);

  useEffect(load, [load]);

  async function change(action: () => unknown, done: string, fallback: string) {
    setError(null);
    setStatus("");
    onBusyChange(true);
    try {
      await action();
      setStatus(done);
    } catch (reason) {
      setError(userFacingError(reason, fallback));
    } finally {
      onBusyChange(false);
      // The control just used was disabled or removed, which drops keyboard focus.
      heading.current?.focus();
    }
  }

  function closeCamera() {
    setCameraOpen(false);
    cameraButton.current?.focus();
  }

  const add = (id: number, image: Blob) =>
    change(
      async () => {
        setPage(await uploadEvidence(id, image, copy));
        setCameraOpen(false);
      },
      copy.imageAdded,
      copy.uploadFailed,
    );

  const remove = (id: number, imageId: number) =>
    change(
      async () => {
        await removeEvidence(id, imageId, copy);
        setPage(
          (current) =>
            current && {
              ...current,
              results: current.results.filter((item) => item.id !== imageId),
            },
        );
      },
      copy.imageRemoved,
      copy.removeFailed,
    );

  const canAdd = page?.can_edit && page.results.length < MAX_IMAGES;
  return (
    <section aria-labelledby="evidence-heading" className="space-y-3">
      <h2
        className="font-semibold"
        id="evidence-heading"
        ref={heading}
        tabIndex={-1}
      >
        {copy.title}
      </h2>
      <p className="text-base-content/70 text-sm">{copy.privacyNote}</p>
      {error ? (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
          {recordId && !page ? (
            <button className="btn btn-sm" onClick={() => load()} type="button">
              {copy.retry}
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="text-sm empty:hidden" role="status">
        {status}
      </p>
      {!recordId ? (
        <>
          <p className="text-sm">{copy.saveFirst}</p>
          <button
            className="btn btn-sm"
            disabled={saving}
            onClick={onSaveDraft}
            type="button"
          >
            {copy.saveDraftAndAdd}
          </button>
        </>
      ) : page ? (
        <>
          {page.held ? (
            <p className="alert alert-info alert-soft">{copy.held}</p>
          ) : null}
          {page.results.length ? (
            <ul className="grid gap-4 sm:grid-cols-2">
              {page.results.map((item, index) => (
                <li key={item.id}>
                  <EvidenceImage item={item} number={index + 1} />
                  {page.can_edit && !page.held ? (
                    <button
                      aria-label={formatMessage(copy.removeImage, {
                        number: index + 1,
                      })}
                      className="btn btn-xs btn-ghost mt-1"
                      disabled={saving}
                      onClick={() => void remove(recordId, item.id)}
                      type="button"
                    >
                      {copy.remove}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">{copy.noImages}</p>
          )}
          {canAdd ? (
            <>
              <label className="fieldset">
                <span className="fieldset-legend">{copy.chooseFile}</span>
                <input
                  accept={IMAGE_TYPES.join(",")}
                  className="file-input w-full"
                  disabled={saving}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    // Cleared so that choosing the same file again still counts.
                    event.target.value = "";
                    if (file) void add(recordId, file);
                  }}
                  type="file"
                />
                <span className="text-base-content/70 text-xs">
                  {formatMessage(copy.fileHint, { count: MAX_IMAGES })}
                </span>
              </label>
              <button
                aria-expanded={cameraOpen}
                className="btn btn-sm"
                disabled={saving}
                onClick={() =>
                  cameraOpen ? closeCamera() : setCameraOpen(true)
                }
                ref={cameraButton}
                type="button"
              >
                {copy.useCamera}
              </button>
              {cameraOpen ? (
                <WebcamCapture
                  busy={saving}
                  onAttach={(photo) => void add(recordId, photo)}
                  onCancel={closeCamera}
                  onPendingChange={onPhotoPendingChange}
                />
              ) : null}
            </>
          ) : page.can_edit ? (
            <p className="text-sm">
              {formatMessage(copy.limitReached, { count: MAX_IMAGES })}
            </p>
          ) : (
            <p className="text-sm">{copy.notEditable}</p>
          )}
        </>
      ) : error ? null : (
        <p role="status">{copy.loading}</p>
      )}
    </section>
  );
}
