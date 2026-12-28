import { formatMessage, type messagesFor } from "../../lib/i18n";

export type Projection = {
  period_name: string;
  expected_fraction_sum: string;
  approved_days: number;
  firm_office_days: number;
  flexible_office_days: number;
  minimum_covered_days: number;
  maximum_covered_days: number;
  gap_after_maximum: string;
  unplanned_eligible_days: number;
};

export function coverageSentence(
  projection: Projection,
  copy: ReturnType<typeof messagesFor>["planner"],
) {
  const { minimum_covered_days: minimum, maximum_covered_days: maximum } =
    projection;
  return formatMessage(copy.coverageSentence, {
    covered: minimum === maximum ? minimum : `${minimum}–${maximum}`,
    expected: projection.expected_fraction_sum,
  });
}
