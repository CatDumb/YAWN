"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

import { messagesFor } from "../lib/i18n";
import { restorePreference, useLanguage } from "../lib/preferences";

import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const language = useLanguage();
  const copy = messagesFor(language).globalError;

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  useEffect(restorePreference, []);

  return (
    <html lang={language}>
      <body>
        <main className="hero bg-base-100 text-base-content min-h-screen">
          <div className="hero-content">
            <div className="card bg-base-200 max-w-lg">
              <div className="card-body">
                <h1 className="card-title text-error">{copy.title}</h1>
                <p>{copy.body}</p>
                <div className="card-actions justify-end">
                  <button className="btn" onClick={reset} type="button">
                    {copy.retry}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
