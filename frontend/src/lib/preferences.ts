import { useSyncExternalStore } from "react";

import { apiFetch } from "./api";
import { languageFromDocument, type Language } from "./i18n";

export type Theme = "system" | "light" | "dark";
export type DisplayPreference = {
  theme: Theme;
  language: Language;
  reduced_motion: boolean;
};

const storageKey = "yawn.preferences";
const changeEvent = "yawn:preferences";

function themeFromDevice(): Theme {
  const theme = document.documentElement.dataset.theme;
  if (theme === "yawn-light") return "light";
  return theme === "yawn-dark" ? "dark" : "system";
}

/** What this device shows now, whether chosen or taken from the browser language. */
export function displayedPreference(): DisplayPreference {
  return {
    theme: themeFromDevice(),
    language: languageFromDocument(),
    reduced_motion: document.documentElement.dataset.reducedMotion === "reduce",
  };
}

function show({ theme, language, reduced_motion }: DisplayPreference) {
  const root = document.documentElement;
  // Without data-theme the stylesheet follows the operating system, including live changes.
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = `yawn-${theme}`;
  root.lang = language;
  root.dataset.reducedMotion = reduced_motion ? "reduce" : "";
  window.dispatchEvent(new Event(changeEvent));
}

type StoredPreference = DisplayPreference & {
  /** True only for a choice made on the sign-in page. Account values never carry it. */
  chosen?: boolean;
};

let sessionEnded = false;

function readStored(): StoredPreference | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "null");
  } catch {
    return null;
  }
}

function store(
  { theme, language, reduced_motion }: DisplayPreference,
  chosen?: boolean,
) {
  const preference = { theme, language, reduced_motion };
  localStorage.setItem(storageKey, JSON.stringify({ ...preference, chosen }));
  show(preference);
}

/** Keeps a choice made before sign-in; the next account without a preference takes it over. */
export function choosePreference(preference: DisplayPreference) {
  store(preference, true);
}

/** Shows an account's preference. A reply that arrives after the session ended is ignored. */
export function applyPreference(preference: DisplayPreference) {
  if (!sessionEnded) store(preference);
}

function resetPreference() {
  localStorage.removeItem(storageKey);
  show({
    theme: "system",
    language: navigator.language.toLowerCase().startsWith("vi") ? "vi" : "en",
    reduced_motion: false,
  });
}

/** Drops everything the signed-out person left on this device. */
export function forgetPreference() {
  sessionEnded = true;
  resetPreference();
}

/** On the sign-in page only a visitor's own choice may remain, even after an unseen expiry. */
export function dropAccountPreference() {
  if (!readStored()?.chosen) forgetPreference();
}

/** Restores the stored choice after React has rebuilt the html element. */
export function restorePreference() {
  const stored = readStored();
  if (stored) show({ ...displayedPreference(), ...stored });
}

async function syncWithAccount(signal: AbortSignal) {
  try {
    const response = await apiFetch("/api/v1/preferences/", { signal });
    if (!response.ok) return;
    const saved = (await response.json()) as DisplayPreference & {
      version?: number;
    };
    if (!saved.version || signal.aborted) return;
    // Version 1 is the untouched default row, so nobody has chosen anything on the server yet.
    if (saved.version > 1) {
      applyPreference(saved);
      return;
    }
    const stored = readStored();
    if (!stored?.chosen) {
      resetPreference();
      return;
    }
    const { theme, language, reduced_motion } = stored;
    // From here the choice belongs to this account and must not reach the next one.
    applyPreference(stored);
    await apiFetch("/api/v1/preferences/", {
      method: "PUT",
      body: JSON.stringify({ ...saved, theme, language, reduced_motion }),
      signal,
    });
  } catch {
    // Offline, slow or unreadable: the device settings stay in use.
  }
}

/** Applies the account's preference, or saves the visitor's choice; never waits over 3 seconds. */
export async function syncPreferences() {
  sessionEnded = false;
  const controller = new AbortController();
  let timer: number | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = window.setTimeout(() => {
      controller.abort();
      resolve();
    }, 3_000);
  });
  await Promise.race([syncWithAccount(controller.signal), limit]);
  window.clearTimeout(timer);
}

function subscribe(callback: () => void) {
  window.addEventListener(changeEvent, callback);
  return () => window.removeEventListener(changeEvent, callback);
}

export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, languageFromDocument, () => "en");
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, themeFromDevice, () => "system");
}
