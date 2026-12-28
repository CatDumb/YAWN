import { apiFetch } from "../../lib/api";
import { ApiError } from "../../lib/errors";
import { formatMessage, messagesFor } from "../../lib/i18n";

export const MAX_IMAGES = 3;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 5 * 1024 * 1024;

type EvidenceCopy = ReturnType<typeof messagesFor>["evidence"];
export type EvidenceItem = {
  id: number;
  created_at: string;
  purge_after: string | null;
};
export type EvidencePage = {
  results: EvidenceItem[];
  can_edit: boolean;
  held: boolean;
};

export function problemMessage(code: unknown, copy: EvidenceCopy) {
  const messages: Record<string, string> = {
    held: copy.held,
    image_limit: formatMessage(copy.limitReached, { count: MAX_IMAGES }),
    invalid_image: copy.invalidImage,
    locked: copy.locked,
    rate_limited: copy.rateLimited,
    stale: copy.recordChanged,
    too_large: copy.tooLarge,
    too_many_pixels: copy.tooManyPixels,
  };
  return messages[String(code)];
}

/** The API explains a refusal with a code, so it reads the same in both languages. */
async function checked(
  response: Response,
  fallback: string,
  copy: EvidenceCopy,
) {
  if (response.ok) return response;
  const body: unknown = await response.json().catch(() => null);
  const code =
    typeof body === "object" && body !== null && "code" in body
      ? body.code
      : null;
  throw new ApiError(problemMessage(code, copy) ?? fallback, response.status);
}

export async function getEvidence(recordId: number, copy: EvidenceCopy) {
  const response = await checked(
    await apiFetch(`/api/v1/work-in-office/${recordId}/evidence/`),
    copy.loadFailed,
    copy,
  );
  return (await response.json()) as EvidencePage;
}

export async function uploadEvidence(
  recordId: number,
  image: Blob,
  copy: EvidenceCopy,
) {
  if (!IMAGE_TYPES.includes(image.type))
    throw new ApiError(copy.invalidImage, 400);
  if (image.size > MAX_BYTES) throw new ApiError(copy.tooLarge, 413);
  const body = new FormData();
  // A fixed name: the original can hold personal details and the server ignores it.
  body.append("image", image, "evidence");
  const response = await checked(
    await apiFetch(`/api/v1/work-in-office/${recordId}/evidence/`, {
      method: "POST",
      body,
    }),
    copy.uploadFailed,
    copy,
  );
  return (await response.json()) as EvidencePage;
}

export async function removeEvidence(
  recordId: number,
  imageId: number,
  copy: EvidenceCopy,
) {
  await checked(
    await apiFetch(`/api/v1/work-in-office/${recordId}/evidence/${imageId}/`, {
      method: "DELETE",
    }),
    copy.removeFailed,
    copy,
  );
}

export async function getEvidenceImage(
  imageId: number,
  copy: EvidenceCopy,
  signal: AbortSignal,
) {
  const response = await checked(
    await apiFetch(`/api/v1/evidence/${imageId}/image/`, { signal }),
    copy.imageFailed,
    copy,
  );
  return response.blob();
}
