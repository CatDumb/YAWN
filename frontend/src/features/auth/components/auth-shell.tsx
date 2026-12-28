"use client";

import type { ReactNode } from "react";

import { messagesFor, type Language } from "../../../lib/i18n";
import {
  choosePreference,
  displayedPreference,
  useLanguage,
  useTheme,
  type Theme,
} from "../../../lib/preferences";

export function AuthShell({ children }: { children: ReactNode }) {
  const language = useLanguage();
  const theme = useTheme();
  const messages = messagesFor(language);
  const copy = messages.auth;

  return (
    <main
      className="bg-base-100 text-base-content min-h-screen px-4 py-10 sm:px-8"
      data-language={language}
    >
      <section className="mx-auto w-full max-w-lg">
        <div className="mb-8 text-center">
          <p className="text-primary text-sm font-bold tracking-widest uppercase">
            YAWN
          </p>
          <p className="text-base-content/70 mt-1 text-sm">{copy.tagline}</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">
            {copy.title}
          </h1>
        </div>
        {children}
        <div
          aria-label={copy.displayOptions}
          className="mt-6 grid grid-cols-2 gap-3"
          role="group"
        >
          <label className="fieldset">
            <span className="fieldset-legend">
              {messages.settings.language}
            </span>
            <select
              className="select w-full"
              onChange={(event) =>
                choosePreference({
                  ...displayedPreference(),
                  language: event.target.value as Language,
                })
              }
              value={language}
            >
              <option value="en">{copy.english}</option>
              <option value="vi">{copy.vietnamese}</option>
            </select>
          </label>
          <label className="fieldset">
            <span className="fieldset-legend">{messages.settings.theme}</span>
            <select
              className="select w-full"
              onChange={(event) =>
                choosePreference({
                  ...displayedPreference(),
                  theme: event.target.value as Theme,
                })
              }
              value={theme}
            >
              <option value="system">{messages.settings.system}</option>
              <option value="light">{messages.settings.light}</option>
              <option value="dark">{messages.settings.dark}</option>
            </select>
          </label>
        </div>
      </section>
    </main>
  );
}
