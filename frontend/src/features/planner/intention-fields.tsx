import type { messagesFor } from "../../lib/i18n";

export type PlannerCopy = ReturnType<typeof messagesFor>["planner"];

/** Location and commitment stay empty until the employee chooses them. */
export type IntentionValues = {
  location: string;
  commitment: string;
  note: string;
};

export function IntentionFields({
  copy,
  onChange,
  values,
}: {
  copy: PlannerCopy;
  onChange: (values: IntentionValues) => void;
  values: IntentionValues;
}) {
  return (
    <>
      <label className="fieldset">
        <span className="fieldset-legend">{copy.location}</span>
        <select
          className="select w-full"
          onChange={(event) =>
            onChange({ ...values, location: event.target.value })
          }
          required
          value={values.location}
        >
          <option disabled value="">
            {copy.choose}
          </option>
          <option value="office">{copy.office}</option>
          <option value="home">{copy.home}</option>
        </select>
      </label>
      <label className="fieldset">
        <span className="fieldset-legend">{copy.commitment}</span>
        <select
          className="select w-full"
          onChange={(event) =>
            onChange({ ...values, commitment: event.target.value })
          }
          required
          value={values.commitment}
        >
          <option disabled value="">
            {copy.choose}
          </option>
          <option value="firm">{copy.firm}</option>
          <option value="flexible">{copy.flexible}</option>
        </select>
      </label>
      <label className="fieldset">
        <span className="fieldset-legend">{copy.privateNote}</span>
        <textarea
          className="textarea w-full"
          maxLength={300}
          onChange={(event) =>
            onChange({ ...values, note: event.target.value })
          }
          value={values.note}
        />
      </label>
    </>
  );
}
