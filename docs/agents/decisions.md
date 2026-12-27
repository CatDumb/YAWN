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
| 2026-12-28 | Evidence and floor plans use a `private` storage alias: local folder in development, S3 in production. Production now refuses to start without `WIO_PRIVATE_S3_BUCKET`. | Container disks are not durable, and `ROADMAP.md` requires object storage. |
| 2026-12-28 | Private images are streamed by an access-checked Django view, not by signed URLs as in `TECHSTACK.md`. | A signed URL can be forwarded, and views could not be audited per person. |
| 2026-12-28 | Backend Sentry no longer sends request bodies or local variables. | They can carry OTP codes and notes. |
| 2026-12-28 | Kept `ROADMAP.md` phase numbers although `phase_3_docs/overall.md` swaps Phases 5 and 6. | Both orders end at the same MVP. |
| 2026-12-28 | Everyone needs another person's approval, managers and HR included. `docs/wio-approval-flow.md` is outdated; the code is right. Nobody may own the approval of their own claim. | HR could assign a manager to their own claim, which allowed self-approval. |
| 2026-12-28 | The transition-balance form moves from Dashboard to Settings. | `overall.md` forbids forms on the Dashboard. |
| 2026-12-28 | Correcting a rejected claim to In office re-checks eligibility. Correcting it to Not in office is always allowed. | The first submission already has this check; a later holiday made the two paths disagree. |
| 2026-12-28 | Fiscal commands run daily from the Compose `cleanup` service and skip reopened periods. | Nothing ran them, so periods never activated or closed. |

## Corrected tests

## Hand-test list for the owner

## Known gaps
