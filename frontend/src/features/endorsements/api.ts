import { apiFetch } from "../../lib/api";
import { ApiError } from "../../lib/errors";

export const MAX_COLLEAGUES = 5;
export const SEARCH_LIMIT = 10;
/** Dispatched after an answer, so the navigation refreshes its count. */
export const ENDORSEMENTS_EVENT = "yawn:endorsements";

export type Colleague = {
  id: number;
  name: string;
  location: string | null;
  email_ending: string | null;
};

type EndorsementState = "requested" | "endorsed" | "withdrawn";

export type Endorsement = {
  id: number;
  colleague_name: string;
  state: EndorsementState;
  history: { state: EndorsementState; at: string }[];
};

type OwnEndorsement = Endorsement & {
  colleague_id: number;
  can_remove: boolean;
};

export type RecordEndorsements = {
  can_tag: boolean;
  results: OwnEndorsement[];
};

export type EndorsementRequest = {
  id: number;
  owner_name: string;
  work_date: string;
  location_choice: "in_office";
  state: EndorsementState;
  can_answer: boolean;
};

type EndorsementRequestPage = {
  results: EndorsementRequest[];
  next_page: number | null;
};

// API details are English only, so callers pass the localized message to show.
function check(response: Response, failure: string) {
  if (!response.ok) throw new ApiError(failure, response.status);
  return response;
}

async function read<T>(response: Response, failure: string) {
  return check(response, failure).json() as Promise<T>;
}

export async function searchColleagues(
  query: string,
  failure: string,
  signal: AbortSignal,
) {
  return read<Colleague[]>(
    await apiFetch(
      `/api/v1/endorsements/colleagues/?q=${encodeURIComponent(query)}`,
      { signal },
    ),
    failure,
  );
}

export async function getRecordEndorsements(recordId: number, failure: string) {
  return read<RecordEndorsements>(
    await apiFetch(`/api/v1/work-in-office/${recordId}/endorsements/`),
    failure,
  );
}

export async function tagColleagues(
  recordId: number,
  colleagueIds: number[],
  failure: string,
) {
  return read<RecordEndorsements>(
    await apiFetch(`/api/v1/work-in-office/${recordId}/endorsements/`, {
      method: "POST",
      body: JSON.stringify({ colleague_ids: colleagueIds }),
    }),
    failure,
  );
}

export async function removeEndorsement(
  recordId: number,
  endorsementId: number,
  failure: string,
) {
  check(
    await apiFetch(
      `/api/v1/work-in-office/${recordId}/endorsements/${endorsementId}/`,
      { method: "DELETE" },
    ),
    failure,
  );
}

export async function getClaimEndorsements(claimId: number, failure: string) {
  return read<Endorsement[]>(
    await apiFetch(`/api/v1/endorsements/claims/${claimId}/`),
    failure,
  );
}

export async function listEndorsementRequests(page: number, failure: string) {
  return read<EndorsementRequestPage>(
    await apiFetch(`/api/v1/endorsements/?page=${page}`),
    failure,
  );
}

export async function answerEndorsementRequest(
  id: number,
  action: "endorse" | "withdraw",
  failure: string,
) {
  check(
    await apiFetch(`/api/v1/endorsements/${id}/${action}/`, {
      method: "POST",
    }),
    failure,
  );
}

/** Names not tagged after the last save. In memory only, so a reload forgets them. */
let untagged: { recordId: number; names: string[] } | null = null;

export function untaggedNames(recordId: number) {
  return untagged?.recordId === recordId ? untagged.names : null;
}

export function forgetUntagged() {
  untagged = null;
}

/**
 * Tag the colleagues picked on the new-record form, once the record exists.
 * Returns where to go when that fails: the record is already saved.
 */
export async function tagAfterSave(
  record: { id: number; location_choice: string | null },
  colleagues: Colleague[],
) {
  if (!colleagues.length || record.location_choice !== "in_office") return null;
  try {
    await tagColleagues(
      record.id,
      colleagues.map((colleague) => colleague.id),
      "",
    );
    return null;
  } catch {
    untagged = {
      recordId: record.id,
      names: colleagues.map((colleague) => colleague.name),
    };
    return `/work-in-office/${record.id}`;
  }
}
