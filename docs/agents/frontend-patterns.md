# Frontend patterns

Paths are under `frontend/src/`.

## Page structure

- Protected pages live in `app/(authenticated)/<route>/page.tsx`, start with `"use client"`, and render
  inside `AppPage` from `features/app-shell/app-page.tsx`.
- `contentWidth` is `narrow` (forms), `medium` (profile, planner) or `wide` (tables, default).
- Header order: eyebrow in `text-primary`, one `h1`, intro text. Smallest full example:
  `app/(authenticated)/reports/page.tsx`.
- Shared UI and typed API calls go in `features/<name>/`. Example: `features/work-in-office/api.ts` and
  `record-form.tsx`. New code should follow this split. Several older pages call `apiFetch` directly.
- Dynamic route `params` is a promise. See `app/(authenticated)/work-in-office/[id]/page.tsx`.
- There is no data-fetching or form library. Pages use `useState`, `useEffect` and `useCallback`.

## App shell and navigation

- `app/(authenticated)/layout.tsx` wraps every protected page in `AppShell`. It restores the session
  once, redirects to `/` on `401` or `403`, and renders children only after the user is known. Do not
  add another session check to a page.
- Add a menu item in `AppShell`: the `routes` array for everyone, or a `canApprove` / `canAdmin` style
  condition for a role. Hiding a link is not access control; the API must check too.
- `lucide-react` provides icons. Mark them `aria-hidden="true"`.
- Window events: dispatch `yawn:approvals` after an approval change to refresh the badge.
  `yawn:endorsements` does the same after an endorsement answer.
  `yawn:preferences` announces a language or theme change; read it with `useLanguage` or `useTheme`.
  `apiFetch` sends `yawn:session-check` on `401` or `403`; the shell then asks `/users/me/` and redirects only if
  the session is gone, because a role denial also returns `403`.
- The shell applies the saved theme, language and motion (`lib/preferences.ts`) before it renders a page.
  The `system` theme sets no `data-theme`, so CSS follows the operating system.
- Every session end goes through `endSession` in `AppShell`: it unmounts the page, drops the account's
  preference from this device and redirects. A page that logs out itself dispatches `yawn:signed-out` first.
- Never put notes or other account data in `localStorage` or `sessionStorage`: it outlives the session on a
  shared computer. Only `choosePreference` (the sign-in page) stores a choice that a later sign-in may upload.
- The browser can restore a whole page on Back after logout. The shell hides itself on `pagehide` and
  checks the session on `pageshow`. Development builds do not show this; test it with a production build.

## Filters in the address

`useQueryState` in `features/approvals/query-state.ts` keeps page and filters in the URL with the native
history API, so back and reload work. Pages that use it need a `Suspense` boundary.

## API client and errors

- Use `apiFetch` from `lib/api.ts` for every call. Never call `fetch` directly. Paths start with
  `/api/v1/` and end with a slash before the query string.
- It returns the raw `Response` and does not throw on HTTP errors. Check `response.ok`.
- In a feature `api.ts`, throw with `apiErrorFromResponse(response, fallback, allowedFields)`. In the
  component, show `userFacingError(reason, fallback)`.
- 4xx `detail` text is shown to the user. 5xx, bad JSON and network errors show the localized fallback
  and unexpected ones go to Sentry.
- For a `409`, keep the user's input and offer a reload. Example: `save` in `record-form.tsx`.
- For field errors, set `aria-invalid`, link the message with `aria-describedby`, and focus the first
  bad field. Example: `record-form.tsx`.
- Retry buttons call `() => retry()`. Passing `retry` directly sends the click event as an
  `AbortSignal`. Every retry path needs a test.

## Languages

- All text is in `lib/messages/en.json` and `lib/messages/vi.json`, grouped by page. Read it with
  `messagesFor(languageFromDocument()).<group>`. Fill `{name}` values with `formatMessage`.
- Add each key to both files with the same `{parameters}`. The Vietnamese file needs real Vietnamese.
- Format dates with `Intl.DateTimeFormat` and `vi-VN` or `en-US`. Use the company time zone for
  deadlines.
- `npm run i18n:check` (`frontend/scripts/check-i18n.mjs`) fails when keys or parameters differ, or
  when it finds hard-coded text. The text scan covers only the folders in `phase3Roots`:
  `app/(authenticated)`, `app/global-error.tsx`, `features/app-shell`, `features/auth`,
  `features/endorsements`, `features/planner`, `features/seating` and `features/work-in-office`. Add new
  feature folders to
  that list.
- The scan is a pattern match. It can flag a class string with spaces that is not directly in
  `className`. `collapsedTooltipClass` in `app-shell.tsx` joins an array to avoid this.
- Show API enums, exclusion reasons and dates through `lib/labels.ts`, never raw. `responseDetail` and
  `apiErrorFromResponse` already translate known API messages.

## Styling

- DaisyUI 5 component classes plus Tailwind 4 utilities. No CSS modules. `app/globals.css` holds the
  `yawn-light` and `yawn-dark` themes and a few global rules.
- Use semantic colors such as `primary`, `base-200`, `error` and `base-content/70`. Never use fixed
  palette colors, because both themes must work.
- Common pieces: `card bg-base-200 shadow-sm`, `alert alert-error`, `btn btn-primary`, `table`,
  `skeleton`, and `fieldset` with `fieldset-legend` for form fields.
- Wrap tables in `overflow-x-auto`. The page itself must not scroll sideways.
- Prettier sorts classes. Run `npx prettier --write <your files>` before finishing.

## Accessibility

- Errors use `role="alert"`. Status, loading and empty messages use `role="status"`.
- Every input has a visible or `sr-only` label. Disclosure buttons set `aria-expanded` and
  `aria-controls`.
- Meaning never depends on color alone. See `features/work-in-office/heatmap.ts`.
- Set `type="button"` on every button that does not submit.
- Reduced motion is handled in `globals.css`. Do not start animations from JavaScript.

## Component tests

- Vitest with jsdom and Testing Library. Test files sit beside the code as `*.test.tsx`. Page tests for
  Phase 3 are together in `app/phase3-pages.test.tsx`; give new pages their own file.
- Mock the network with `vi.hoisted` and `vi.mock("@/lib/api", ...)`, and return real `Response`
  objects. Example: `responseFor` in `app/phase3-pages.test.tsx`.
- `vi.mock` must name the module by a path that resolves to the same file the code imports. Both
  `@/lib/api` and relative paths are in use and work.
- Mock `next/navigation` when the component uses the router. Example:
  `features/work-in-office/record-form.test.tsx`.
- Find elements by role and visible name. Call `afterEach(cleanup)`; it is not automatic here.
- `user-event` is not installed. Use `fireEvent`.
