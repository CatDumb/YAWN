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

export function applyPreference({
  theme,
  language,
  reduced_motion,
}: DisplayPreference) {
  const preference = { theme, language, reduced_motion };
  localStorage.setItem(storageKey, JSON.stringify(preference));
  show(preference);
}

/** Restores the stored choice after React has rebuilt the html element. */
export function restorePreference() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (stored) show({ ...displayedPreference(), ...stored });
  } catch {
    // Damaged storage leaves the default look in place.
  }
}

/** Applies the account's saved preference, or saves this device's choice on first sign-in. */
export async function syncPreferences() {
  try {
    const response = await apiFetch("/api/v1/preferences/");
    if (!response.ok) return;
    const saved = (await response.json()) as DisplayPreference & {
      version?: number;
    };
    if (!saved.version) return;
    // Version 1 is the untouched default row, so nobody has chosen anything on the server yet.
    if (saved.version > 1) {
      applyPreference(saved);
      return;
    }
    const device = displayedPreference();
    if (
      device.theme === saved.theme &&
      device.language === saved.language &&
      device.reduced_motion === saved.reduced_motion
    )
      return;
    await apiFetch("/api/v1/preferences/", {
      method: "PUT",
      body: JSON.stringify({ ...saved, ...device }),
    });
  } catch {
    // Offline or unreadable: the device settings stay in use.
  }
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
