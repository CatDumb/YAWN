"use client";

import { useEffect, useState } from "react";

import { isAbortError, userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import { getEvidenceImage, type EvidenceItem } from "./api";

/** Loads one image with the session cookie. The object URL lives as long as this component. */
export function EvidenceImage({
  item,
  number,
}: {
  item: EvidenceItem;
  number: number;
}) {
  const language = languageFromDocument();
  const copy = messagesFor(language).evidence;
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    getEvidenceImage(item.id, copy, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((reason) => {
        if (!controller.signal.aborted && !isAbortError(reason))
          setError(userFacingError(reason, copy.imageFailed));
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [copy, item.id]);

  const label = formatMessage(copy.imageLabel, { number });
  return (
    <div>
      {error ? (
        <p className="text-error text-sm" role="alert">
          {error}
        </p>
      ) : url ? (
        <a href={url} rel="noreferrer" target="_blank">
          {/* next/image would fetch and cache private images on the server. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            alt={label}
            className="rounded-box bg-base-300 h-48 w-full object-contain"
            src={url}
          />
          <span className="sr-only">{copy.opensNewTab}</span>
        </a>
      ) : (
        <div
          aria-label={copy.loading}
          className="skeleton h-48"
          role="status"
        />
      )}
      {item.purge_after ? (
        <p className="text-base-content/70 mt-1 text-xs">
          {formatMessage(copy.keptUntil, {
            date: new Intl.DateTimeFormat(
              language === "vi" ? "vi-VN" : "en-US",
              { dateStyle: "medium" },
            ).format(new Date(item.purge_after)),
          })}
        </p>
      ) : null}
    </div>
  );
}
