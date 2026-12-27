import {
  formatMessage,
  languageFromDocument,
  messagesFor,
  type Language,
} from "./i18n";

// The English catalog holds the exact text the API sends, so it doubles as the lookup key.
const english = messagesFor("en");

export function localeFor(language: Language = languageFromDocument()) {
  return language === "vi" ? "vi-VN" : "en-US";
}

/** Formats a calendar date (YYYY-MM-DD) without shifting it between time zones. */
export function formatDay(value: string) {
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(localeFor(), { dateStyle: "medium" }).format(
    date,
  );
}

export function roleLabel(value: string | number) {
  const copy = messagesFor().workInOffice;
  const labels: Record<string, string> = {
    employee: copy.auditRoleEmployee,
    manager: copy.auditRoleManager,
    hr_admin: copy.auditRoleHrAdmin,
    superuser: copy.auditRoleSuperuser,
    system: copy.auditRoleSystem,
  };
  return labels[String(value)] ?? copy.auditRoleUnknown;
}

export function periodStateLabel(value: string) {
  const copy = messagesFor().reports;
  const labels: Record<string, string> = {
    upcoming: copy.periodUpcoming,
    active: copy.periodActive,
    reconciliation: copy.periodReconciliation,
    final: copy.periodFinal,
  };
  return labels[value] ?? value;
}

export function assignmentLabel(value: string) {
  const copy = messagesFor().reports;
  const labels: Record<string, string> = {
    benched: copy.assignmentBenched,
    same_base: copy.assignmentSameBase,
    different_base: copy.assignmentDifferentBase,
    legacy: copy.assignmentLegacy,
  };
  return labels[value] ?? value;
}

/** Translates "Weekend; Approved leave" style exclusion reasons from the API. */
export function reasonLabel(value: string) {
  const copy: Record<string, string> = messagesFor().reasons;
  return value
    .split("; ")
    .map((part) => {
      const key = Object.entries(english.reasons).find(
        ([, text]) => text === part,
      )?.[0];
      return key ? copy[key] : part;
    })
    .join("; ");
}

function parameterLabel(name: string, value: string) {
  if (name === "reason") return reasonLabel(value);
  if (name === "status") return assignmentLabel(value);
  if (name === "date") return formatDay(value);
  if (name === "label")
    return roleLabel(value === "HR/admin" ? "hr_admin" : value).toLowerCase();
  return value;
}

/** Translates a known English API message, or returns null when it is not in the catalog. */
export function translateApiMessage(message: string): string | null {
  const copy: Record<string, string> = messagesFor().apiErrors;
  for (const [key, template] of Object.entries(english.apiErrors)) {
    if (template === message) return copy[key];
    if (!template.includes("{")) continue;
    const pattern = template
      .replace(/[.*+?^$()|[\]\\]/g, "\\$&")
      .replace(/\{(\w+)\}/g, "(?<$1>.+)");
    const parameters = message.match(new RegExp(`^${pattern}$`))?.groups;
    if (parameters)
      return formatMessage(
        copy[key],
        Object.fromEntries(
          Object.entries(parameters).map(([name, value]) => [
            name,
            parameterLabel(name, value),
          ]),
        ),
      );
  }
  return null;
}

/** API text for display: never English on a Vietnamese screen. */
export function apiMessage(message: string, fallback: string) {
  if (languageFromDocument() === "en") return message;
  return translateApiMessage(message) ?? fallback;
}
