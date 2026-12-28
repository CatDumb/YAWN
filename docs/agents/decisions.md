# MVP build decisions

Running log for the Phase 3 to 6 build. Newest entries go at the end of each section.

## Owner decisions (2026-12-28)

- The MVP ends at Phase 6. Phases 7 and 8 are out of scope.
- From Phase 3 onward, no release-candidate environment is required. Local automated checks are the
  acceptance gate, and the owner tests by hand later. This supersedes the release-candidate
  requirements in `phase_3_docs/`.
- Sub-agents build, review, and maintain the knowledge base. The lead agent decides open questions
  and records them here.
- Allowed while the owner is away: install packages, download the Playwright browser, start Docker
  Desktop with throwaway containers, push the feature branch, and keep one draft pull request open.

## Working rules

- All work happens on the branch `feat/mvp-phases-3-6`. Never merge it or push to `main`: that
  triggers the staging workflow.
- Builders commit only to their own worktree branch. Only the lead agent merges and pushes. Commits
  follow Conventional Commits.
- Never touch the owner's running `yawn-*` containers or the `yawn_postgres-data` volume.
- Never tick a checklist item without a passing test or a named code reference.
- Never weaken or delete a test to make a check pass. A test that pins behavior the audit proved wrong
  may be corrected, and each case is listed under "Corrected tests".

## Lead decisions

| Date | Decision | Reason |
| --- | --- | --- |
| 2026-12-28 | Upgraded Sentry 10 to 11 with every `dataCollection` category off (`frontend/src/lib/sentry-privacy.ts`). | Sentry 11 collects bodies, cookies and user data by default; bodies carry OTP codes. |
| 2026-12-28 | Set `agentRules: false` and `experimental.agentUpgrade: false` in `next.config.ts`. | `next dev` otherwise writes its own agent instructions into the repository. |
| 2026-12-28 | Added `E2E_BACKEND_PORT` for the browser tests. | Windows can reserve port 8100 while Docker Desktop runs. |
| 2026-12-28 | Evidence and floor plans use a `private` storage alias: local folder in development, Cloudflare R2 in production (owner's choice). Production refuses to start without the four `WIO_R2_*` settings. | Container disks are not durable, and `ROADMAP.md` requires object storage. |
| 2026-12-28 | Private images are streamed by an access-checked Django view, not by signed URLs as in `TECHSTACK.md`. | A signed URL can be forwarded, and views could not be audited per person. |
| 2026-12-28 | Backend Sentry no longer sends request bodies or local variables. | They can carry OTP codes and notes. |
| 2026-12-28 | Kept `ROADMAP.md` phase numbers although `phase_3_docs/overall.md` swaps Phases 5 and 6. | Both orders end at the same MVP. |
| 2026-12-28 | Everyone needs another person's approval, managers and HR included. `docs/wio-approval-flow.md` is outdated; the code is right. Nobody may own the approval of their own claim. | HR could assign a manager to their own claim, which allowed self-approval. |
| 2026-12-28 | The transition-balance form moves from Dashboard to Settings. | `overall.md` forbids forms on the Dashboard. |
| 2026-12-28 | Correcting a rejected claim to In office re-checks eligibility. Correcting it to Not in office is always allowed. | The first submission already has this check; a later holiday made the two paths disagree. |
| 2026-12-28 | Fiscal commands run daily from the Compose `cleanup` service and skip reopened periods. | Nothing ran them, so periods never activated or closed. |
| 2026-12-28 | **Fiscal jobs:** a period is closed automatically only if the daily job already saw it during the 14 days before its cutoff. Other periods wait for a person, in Django Admin or with `finalize_fiscal_period <id>`. | Closing expires claims and deletes Planner data for good. An old database must not lose data on the first run without notice. |
| 2026-12-28 | **Rules:** ending a policy rule without a successor gives an Admin warning, not a block. | The old rule must end before the new one can be added. |
| 2026-12-28 | **Planner:** plan coverage counts whole office days: approved, plus Firm, plus Flexible. The exact definition is in `domain.md`. | The old numbers added fractions and showed gaps that did not exist. |
| 2026-12-28 | **Language:** a saved preference decides the language of emails. People who never saved one get English and Vietnamese together. A language or theme picked on the sign-in page is saved to an account that has none. | Nobody is guessed to prefer English, and the next person on a shared computer inherits nothing. |
| 2026-12-28 | **Manager workflow:** a batch approval has no undo; HR can reverse. A change of manager starts tomorrow at the earliest. History stays with the manager who decided. | Started assignments are immutable, and history must show who decided. |
| 2026-12-28 | **Logs:** query strings and request objects are kept out of access logs, application logs and Sentry. | They contained the names people searched for. |
| 2026-12-28 | **Endorsements:** a colleague may decline. HR has no view of endorsements. People who share a name are told apart by base location, then by up to 3 letters of the email name. | Wrong requests would otherwise stay open until the period closes. The hint reveals as little as possible. |
| 2026-12-28 | **Evidence visibility:** managers and HR see photos only after a submission. On a Not in office record only the owner sees them, also under a legal hold. | A hold stops deletion; it does not grant viewing. |
| 2026-12-28 | **Evidence retention beyond the plan:** photos on an unsent draft go 90 days after its last change. Photos on a record changed to Not in office go at the next daily purge. | Otherwise they would stay for ever. |
| 2026-12-28 | **Image limits:** 5 MB, and 52 megapixels for JPEG or 16 for PNG and WebP. Floor plans have the same limits. | Two server processes must fit in ordinary memory. |
| 2026-12-28 | **Seats:** retiring a seat or floor also releases today's booking. Past dates show only your own seat. Nobody is notified of a release. | Smallest behavior that keeps bookings correct and private. |
| 2026-12-28 | CI checks commit titles except on merge commits. | Git writes merge titles itself, and rewriting pushed history is riskier. |

## Corrected tests

These tests pinned behavior that the audit or a lead decision changed. No other existing test was
weakened.

- Policy: `test_used_assignment_and_rule_are_immutable` became
  `test_used_assignment_and_rule_can_only_be_end_dated`.
- Planner coverage: fraction values and field names in `test_phase3_contracts.py`,
  `test_planner_dynamic_exclusions.py`, `phase3-pages.test.tsx` and `dashboard-retry.spec.ts`.
- Dashboard: the heatmap query limit went from 10 to 11; ineligible days are buttons, not disabled spans.
- Dates and text: localized dates, CSV headers, and the removed self-approval text.
- Session: `app-shell.test.tsx` expected the page to stay visible after logout.
- Record form: tests now wait for the company date, and typed notes no longer pass through
  `sessionStorage`.
- Images: one pixel limit became one limit per format.

## Hand-test list for the owner

See [../hand-test.md](../hand-test.md).

## Questions for the owner

- **Plan coverage and the transition balance:** the balance's target counts as expected, but its achieved
  days do not count as covered, exactly as in the approved ratio. An employee with a balance can see a
  gap that no plan can close. Keep it, or leave the balance out of coverage?
- **Declining an endorsement:** the plan did not mention it. Is it wanted?

- **Security CI:** `dependency-audit` fails on CVE-2026-137940 in Pillow 13.0.0, which has no fixed release. It
  needs `ImageMath` and a TIFF image; YAWN uses neither (`ALLOWED_FORMATS`). Ignore this one ID in
  `security.yml` until a fix exists, or keep the check red?

## Known gaps

- Past ratios that moved before the location fix are not repaired.
- A session that expires while someone types still loses the unsaved text.
- If a visitor picks a language, leaves, and someone else without a saved preference signs in on that
  browser, that person takes over the choice.
- Focus is lost after "Next" or "Previous" on the approvals list.
- A record changed from Not in office back to In office offers no photo step; photos can be changed only on
  a draft or a rejected record.
- If leave or a holiday is added after a seat was booked, the booking stays until it is released.
- Search has no rate limit, so a colleague could collect names slowly.
- Not tested by anyone: a real R2 bucket, a real camera or phone, Safari, Firefox, a screen reader,
  and a native review of the Vietnamese text.
- Moved to Phase 7 by `ROADMAP.md`: email through a background queue, exports for managers and HR, and
  team dashboards.
