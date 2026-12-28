"use client";

import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import { MAX_COLLEAGUES, type Colleague } from "./api";
import { colleagueLabel, ColleaguePicker } from "./colleague-picker";

type Props = {
  onChange: (colleagues: Colleague[]) => void;
  value: Colleague[];
};

/** Collects colleagues on the new-record form. They are tagged after the record is saved. */
export function ColleagueField({ onChange, value }: Props) {
  const copy = messagesFor(languageFromDocument()).endorsements;
  return (
    <fieldset className="fieldset" tabIndex={-1}>
      <legend className="fieldset-legend">
        {copy.fieldTitle}{" "}
        <span className="text-base-content/60 font-normal">
          {copy.fieldOptional}
        </span>
      </legend>
      <p className="text-base-content/70 text-sm">{copy.ownerIntro}</p>
      {value.length ? (
        <ul className="space-y-1">
          {value.map((colleague) => (
            <li
              className="flex items-center justify-between gap-2"
              key={colleague.id}
            >
              <span className="min-w-0 text-sm font-medium break-words">
                {colleagueLabel(colleague)}
              </span>
              <button
                aria-label={formatMessage(copy.removeLabel, {
                  name: colleagueLabel(colleague),
                })}
                className="btn btn-ghost btn-sm"
                onClick={(event) => {
                  event.currentTarget.closest("fieldset")?.focus();
                  onChange(value.filter((item) => item.id !== colleague.id));
                }}
                type="button"
              >
                {copy.remove}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {value.length < MAX_COLLEAGUES ? (
        <ColleaguePicker
          excludedIds={value.map((colleague) => colleague.id)}
          onPick={(colleague) => onChange([...value, colleague])}
        />
      ) : (
        <p className="text-base-content/70 text-sm" role="status">
          {copy.limitReached}
        </p>
      )}
    </fieldset>
  );
}
