# Agent knowledge base

Facts for agents changing YAWN. Checked against the code on 2026-12-28 (starting from commit `74e36cb`). If a file
here and the code disagree, trust the code and fix the file.

For what to build: [decisions.md](decisions.md), then [mvp-plan.md](mvp-plan.md), then `ROADMAP.md`.
For how things work now: the code, then these files. `phase_3_docs/` and the older files in `docs/`
come last.

| File | Content |
| --- | --- |
| [decisions.md](decisions.md) | Owner rules and lead decisions. Overrides older documents. |
| [mvp-plan.md](mvp-plan.md) | Scope and rules for Phases 4, 5, 6A and 6B. |
| [architecture.md](architecture.md) | Apps, request flow, auth, company scoping, roles, settings, what is not built yet. |
| [domain.md](domain.md) | WIO states, locks and versions, fiscal periods, ratio, approval ownership, planner privacy, audit events. |
| [backend-patterns.md](backend-patterns.md) | Conventions to copy for Django and DRF code, with one example each. |
| [frontend-patterns.md](frontend-patterns.md) | Pages, app shell, API client, errors, i18n, styling, accessibility, component tests. |
| [testing.md](testing.md) | Commands, fixtures, parallel test runs, PostgreSQL versus SQLite. |
| [pitfalls.md](pitfalls.md) | Traps confirmed in the code, open security gaps, and doc/code disagreements. |

## Task to files

Backend paths are under `backend/`, frontend paths under `frontend/src/`.

| Task | Files to touch or read |
| --- | --- |
| Add an API endpoint | `apps/<app>/serializers.py`, a service module, a view module, `apps/<app>/urls.py`, `tests/`. For a new app also `config/api_urls.py` and `INSTALLED_APPS` in `config/settings/base.py`. |
| Add an authenticated page | `app/(authenticated)/<route>/page.tsx`, `lib/messages/en.json`, `lib/messages/vi.json`, a page test. For a menu entry also `features/app-shell/app-shell.tsx` and its test. |
| Add a feature folder in the frontend | `features/<name>/`, plus the `phase3Roots` list in `frontend/scripts/check-i18n.mjs`. |
| Add a model with audit | `apps/<app>/models.py`, a new migration, a service that writes `AuditEvent`, `apps/<app>/admin.py`, `tests/`. |
| Add a WIO audit event | `audit_record` in `apps/work_logs/services.py`, `auditActionLabel` in both `app/(authenticated)/work-in-office/[id]/page.tsx` and `app/(authenticated)/approvals/page.tsx`, both message files, [domain.md](domain.md). |
| Change WIO states or transitions | `apps/work_logs/models.py` (`WorkInOfficeRecord`), `services.py`, `approvals.py`, `ratio.py`, `reports.py`, the record types and state labels in the frontend. |
| Extend the manager queue (Phase 4) | `apps/work_logs/approvals.py`, `ordered_approval_queue` and the `Approval*View` classes in `apps/work_logs/views.py`, `app/(authenticated)/approvals/page.tsx`. |
| Administer manager assignments (Phase 4) | `ManagerAssignment` in `apps/accounts/models.py`, `ManagerAssignmentAdmin` in `apps/accounts/admin.py`, `effective_manager` in `apps/work_logs/services.py`. |
| Add endorsements (Phase 5) | New app `apps/endorsements` with models linked to `WorkInOfficeRecord` and `CompanyMembership`, `WorkInOfficeDetailView`, `features/work-in-office/record-form.tsx`, the record detail page. |
| Change evidence images | `apps/evidence`, `features/evidence`, "Evidence" in [domain.md](domain.md). |
| Add floor plans, seats (Phase 6) | New app `apps/seating`, `apps/common/images.py`, `STORAGES` in `config/settings/base.py`, the `cleanup` service in `compose.yaml`, `record-form.tsx`. Read "Not built yet" in [architecture.md](architecture.md) first. |
| Add an environment variable | `config/settings/base.py` (and `production.py` if it must be enforced), `backend/.env.example`, root `.env.example`, `compose.yaml` if a container needs it. |
| Add a scheduled job | `apps/<app>/management/commands/`, the `cleanup` loop in `compose.yaml`. |
| Add an end-to-end journey | `tests/e2e/*.spec.ts`, seed data in `tests/e2e/bootstrap.py`. |
