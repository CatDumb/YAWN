import { useState } from "react";

import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import { dateReason, formatDate } from "../work-in-office/heatmap";
import {
  IntentionFields,
  type IntentionValues,
  type PlannerCopy,
} from "./intention-fields";

export type Intention = {
  id: number;
  date: string;
  location: string;
  commitment: string;
  note: string;
  excluded_reason: string;
  series_id: number | null;
  version: number;
};

export type EditScope = "one" | "future" | "series";

export function intentionLine(intention: Intention, copy: PlannerCopy) {
  return formatMessage(copy.intentionLine, {
    commitment: intention.commitment === "firm" ? copy.firm : copy.flexible,
    location: intention.location === "office" ? copy.office : copy.home,
  });
}

/** Edit one saved intention. Give it a `key` per intention, so its fields start fresh. */
export function IntentionEditor({
  intention,
  onCancel,
  onDelete,
  onDeleteSeries,
  onSave,
  today,
}: {
  intention: Intention;
  onCancel: () => void;
  onDelete: () => void;
  onDeleteSeries: () => void;
  onSave: (values: IntentionValues, scope: EditScope) => void;
  today: string;
}) {
  const messages = messagesFor(languageFromDocument());
  const copy = messages.planner;
  const [values, setValues] = useState<IntentionValues>({
    location: intention.location,
    commitment: intention.commitment,
    note: intention.note,
  });
  const [scope, setScope] = useState<EditScope>("one");
  const [confirming, setConfirming] = useState(false);
  const excluded = Boolean(intention.excluded_reason);

  return (
    <>
      <h2 className="card-title" id="planner-panel-title">
        {formatMessage(copy.editTitle, { date: formatDate(intention.date) })}
      </h2>
      {excluded ? (
        <>
          <p className="alert alert-warning">
            {formatMessage(copy.excludedNotice, {
              reason: dateReason(intention.excluded_reason, messages.dashboard),
            })}
          </p>
          <p>{intentionLine(intention, copy)}</p>
          {intention.note ? (
            <p className="break-words whitespace-pre-wrap">{intention.note}</p>
          ) : null}
        </>
      ) : (
        <div className="grid gap-3">
          <IntentionFields copy={copy} onChange={setValues} values={values} />
          {intention.series_id && intention.date >= today ? (
            <label className="fieldset">
              <span className="fieldset-legend">{copy.applyChangesTo}</span>
              <select
                className="select w-full"
                onChange={(event) => setScope(event.target.value as EditScope)}
                value={scope}
              >
                <option value="one">{copy.thisOccurrenceOnly}</option>
                <option value="future">{copy.thisAndFuture}</option>
                <option value="series">{copy.wholeSeriesToday}</option>
              </select>
            </label>
          ) : null}
        </div>
      )}
      {confirming ? (
        <div className="alert alert-warning alert-vertical" role="alert">
          <span>{copy.confirmSeriesDelete}</span>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-error btn-sm"
              onClick={onDeleteSeries}
              type="button"
            >
              {copy.confirmSeriesDeleteAction}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setConfirming(false)}
              type="button"
            >
              {copy.cancel}
            </button>
          </div>
        </div>
      ) : null}
      <div className="card-actions">
        {excluded ? null : (
          <button
            className="btn btn-primary"
            onClick={() => onSave(values, scope)}
            type="button"
          >
            {copy.saveChanges}
          </button>
        )}
        <button className="btn" onClick={onCancel} type="button">
          {copy.close}
        </button>
        <button className="btn btn-ghost" onClick={onDelete} type="button">
          {copy.deleteDay}
        </button>
        {intention.series_id ? (
          <button
            className="btn btn-ghost"
            onClick={() => setConfirming(true)}
            type="button"
          >
            {copy.deleteSeriesToday}
          </button>
        ) : null}
      </div>
    </>
  );
}
