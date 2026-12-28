# Architecture

## Parts

- `backend/`: Django 5.2 and DRF. One deployable, PostgreSQL in production.
- `frontend/`: Next.js 16 App Router, React 19. Pages are client components that call the API from
  the browser. There are no Next.js API routes, server actions, rewrites or auth middleware.
- `tests/e2e/`: Playwright specs that start both.
- `compose.yaml`: `db`, `backend`, `cleanup`, `frontend`.

## Backend apps

| App | Owns |
| --- | --- |
| `apps.accounts` | `User` (email login, no username), `Company`, `CompanyMembership`, `ManagerAssignment`, `AccessRequest`, `EmailOTPChallenge`, `UserPreference`, auth endpoints. |
| `apps.work_logs` | WIO records, approvals, fiscal periods, policy rules, ratio, reports, planner, dashboard, profile. |
| `apps.audit` | `AuditEvent` only. No views and no admin registration. |
| `apps.seating` | `Floor`, `Seat`, `SeatBooking`, floor plan images, the seat map and the HR editor API. |
| `apps.endorsements` | `Endorsement`, colleague search, the colleague's answers, summaries for owner and manager. |

`seating` and `endorsements` import `work_logs`, `accounts` and `audit`. `work_logs` imports `accounts`
and `audit`. `accounts` refers to `work_logs.BaseLocation` by string. Keep that direction to avoid
import cycles. The one call back, from `save_record` to `clear_tags`, is imported inside the function.

Modules in `apps/work_logs`:

| Module | Role |
| --- | --- |
| `services.py` | Clock, eligibility, snapshots, period lock, save/reject/reverse, audit helper, transition baseline. |
| `approvals.py` | Manager and HR actions: approve, reject, undo, assign, expire. |
| `lifecycle.py` | Moves fiscal periods between date-derived states. |
| `finalization.py` | Expire, freeze and purge at cutoff. |
| `ratio.py`, `reports.py` | Ratio ledger, report data, CSV, frozen revisions. |
| `planner.py` | Private intentions. |
| `*_views.py`, `views.py` | HTTP only. Business rules belong in the modules above. |

## Request flow

1. A page calls `apiFetch("/api/v1/...")` in `frontend/src/lib/api.ts`. The base URL is
   `NEXT_PUBLIC_API_URL`, read at build time, default `http://localhost:8000`.
2. `config/urls.py` sends `/api/` to `config/api_urls.py`, which mounts both apps under `/api/v1/`.
   `/health/`, `/ready/` and `/admin/` are outside `/api/`.
3. `RequestLogMiddleware` in `config/middleware.py` adds `X-Request-ID` and logs one JSON line.
4. DRF checks session, then permissions. The view resolves one membership, validates with a
   serializer, calls a service, and maps exceptions to a status code.

## Auth, session, CSRF

- Login is an emailed six-digit code: `OTPRequestView`, then `OTPVerifyView`. The session is a
  Django session cookie that lasts a fixed 14 days.
- API authentication is DRF `SessionAuthentication` only. An anonymous request gets `403`, not `401`.
- Unsafe requests need `X-CSRFToken`. `apiFetch` gets the token from the cookie or from
  `/api/v1/auth/csrf/`, and always sends `credentials: "include"`.
- `apiFetch` leaves `Content-Type` unset for a `FormData` body, so it can already send uploads.
- Frontend and API are different origins. CORS uses `DJANGO_CORS_ALLOWED_ORIGINS`, CSRF uses
  `DJANGO_CSRF_TRUSTED_ORIGINS`. Scripts can read only the headers in `CORS_EXPOSE_HEADERS`.
- Public views opt out explicitly with `authentication_classes = []` and
  `permission_classes = [AllowAny]`. `OTPVerifyView` adds `csrf_protect`.

## Company scoping and roles

- Default permissions: `IsAuthenticated` plus `HasActiveCompanyMembership`.
- The product has one active company. Production enforces it with `WIO_ENFORCE_SINGLE_COMPANY`; it is
  off by default elsewhere, so every query must still filter by company.
- `membership_for(user)` in `apps/work_logs/views.py` returns the only active membership, or raises
  `404` when there is not exactly one. A superuser without a membership passes the permission class
  and still gets `404` here.
- `role_membership(user, role, label)` in `apps/work_logs/approvals.py` also requires a role. Queue
  views turn its error into `403`; `ApprovalDecisionView` turns it into `400`.
- Roles are `CompanyMembership.Role`: `employee`, `manager`, `hr_admin`. One role per membership.
  Every role can record its own WIO.

| Capability | employee | manager | hr_admin |
| --- | --- | --- | --- |
| Own WIO, planner, reports, profile | yes | yes | yes |
| See and decide claims whose owner snapshot is their membership | no | yes | no |
| Ownership queue, assign or reassign pending claims | no | no | yes |
| Book, move and release own seat; see who holds a seat | yes | yes | yes |
| Edit floors, plan images and seats | no | no | yes |
| Django Admin for policy, periods, overrides | no | no | yes, also needs `is_staff` |

Django Admin uses its own checks: `AuditedAdmin` in `apps/work_logs/admin.py` and
`_is_identity_admin` in `apps/accounts/admin.py`.

`/api/v1/users/me/` returns `company_id`, `company` and `role` for the membership. It does not return
the membership ID.

## Settings modules

| Module | Use |
| --- | --- |
| `config.settings.base` | Shared. Reads `.env` only when `DJANGO_READ_DOT_ENV_FILE=true`. |
| `config.settings.development` | Local and Compose. PostgreSQL, console email, public API docs. |
| `config.settings.test` | Default for pytest. In-memory SQLite, or `TEST_DATABASE_URL`. In-memory email. |
| `config.settings.e2e` | Playwright. File SQLite in `backend/.e2e`, file email, fixed `WIO_FIXED_NOW`. |
| `config.settings.production` | Fails at startup on a weak secret, missing hosts, or invalid SMTP or app URL. |

## Scheduled work

The Compose `cleanup` service runs `purge_expired_otps`, `clearsessions`, `run_fiscal_jobs` and
`purge_orphan_floor_plans` once a day. They are independent: one failure does not stop the others. `run_fiscal_jobs` advances periods,
sends each person the Planner purge notice once, and finalizes periods past their cutoff. It never
finalizes a reopened period, or one it did not see during the 14 days before the cutoff. `advance_fiscal_periods`, `finalize_fiscal_period` and `notify_planner_purge` remain for
manual use.
There is no task queue; email is sent inside the web request. Sign-in, approval and rejection emails use the saved
language, or English and Vietnamese together when the person has not saved a preference (no
`UserPreference` row, or the untouched default row that signing in creates).

## Not built yet

State at commit `54eb3ef`. Phase 4 to 6 work has started since, so check the code first. There was no
evidence code in `backend/apps`, `backend/config` or `frontend/src`.

- Phase 4: no queue filters, no bulk actions, no manager-assignment API or frontend. `GET
  /api/v1/approvals/<id>/` returns the employee's note, but the approvals page never calls it, so a
  manager sees only "Note available".
- Phase 5: built, see `apps.endorsements` above.
- Phase 6: seats are built (`apps/seating`). No evidence models. The groundwork was being added, uncommitted, when this was
  written: `apps/common/images.py` (`sanitize_image`), Pillow, `django-storages`, and a `private` entry
  in `STORAGES` (a local folder, or S3 when `WIO_PRIVATE_S3_BUCKET` is set). Use
  `storages["private"]`, never the `default` storage. Containers run as non-root and their file system
  is not persistent.
- DRF throttling is not configured. Existing limits count database rows, as in `OTPRequestView`.
- The frontend sets no `Permissions-Policy` header. Browsers allow webcam access only on HTTPS or
  localhost.
