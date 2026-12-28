"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { isAbortError, userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import { SEARCH_LIMIT, searchColleagues, type Colleague } from "./api";

type Props = {
  excludedIds: number[];
  onPick: (colleague: Colleague) => void;
};

type Search = { query: string; people?: Colleague[]; error?: string };

function canSearch(query: string) {
  return query.split(/\s+/).some((word) => word.length >= 2);
}

/** Name plus the hint the API sends when several people share it. */
export function colleagueLabel(colleague: Colleague) {
  const copy = messagesFor(languageFromDocument()).endorsements;
  return [
    colleague.name,
    colleague.location,
    colleague.email_ending
      ? formatMessage(copy.emailEnding, { ending: colleague.email_ending })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ColleaguePicker({ excludedIds, onPick }: Props) {
  const copy = messagesFor(languageFromDocument()).endorsements;
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [search, setSearch] = useState<Search>({ query: "" });
  const query = text.trim();
  const current = canSearch(query) && search.query === query ? search : null;
  const people = current?.people?.filter(
    (person) => !excludedIds.includes(person.id),
  );

  // The last allowed pick removes this box. Hand its focus to the enclosing group.
  useLayoutEffect(() => {
    const input = inputRef.current;
    return () => {
      if (input && document.activeElement === input)
        input
          .closest<HTMLElement>("[tabindex='-1']")
          ?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!canSearch(query)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchColleagues(query, copy.searchFailed, controller.signal)
        .then((found) => setSearch({ query, people: found }))
        .catch((reason) => {
          if (!isAbortError(reason))
            setSearch({
              query,
              error: userFacingError(reason, copy.searchFailed),
            });
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [copy.searchFailed, query]);

  return (
    <div className="space-y-2">
      <label className="block">
        <span className="sr-only">{copy.searchLabel}</span>
        <input
          aria-describedby={hintId}
          autoComplete="off"
          className="input w-full"
          maxLength={100}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter must not submit the record form around this field.
            if (event.key === "Enter") event.preventDefault();
          }}
          placeholder={copy.searchPlaceholder}
          ref={inputRef}
          type="search"
          value={text}
        />
      </label>
      <p
        className="text-base-content/70 text-sm"
        id={hintId}
        role={current?.error ? "alert" : "status"}
      >
        {current?.error ??
          (!canSearch(query)
            ? copy.searchHint
            : !people
              ? copy.searching
              : !people.length
                ? copy.searchEmpty
                : current?.people?.length === SEARCH_LIMIT
                  ? copy.searchCapped
                  : copy.searchPick)}
      </p>
      {people?.length ? (
        <ul className="menu bg-base-100 rounded-box w-full">
          {people.map((person) => (
            <li key={person.id}>
              <button
                onClick={() => {
                  onPick(person);
                  setText("");
                  inputRef.current?.focus();
                }}
                type="button"
              >
                <span className="break-words">{colleagueLabel(person)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
