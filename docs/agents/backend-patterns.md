# Backend patterns

Paths are under `backend/`. Copy the named example.

## Models

- Put rules that the database can hold in `Meta.constraints`, named `<app>_<meaning>`. Example:
  `WorkInOfficeRecord.Meta` in `apps/work_logs/models.py`.
- Put cross-row and cross-company checks in `clean()`. `save()` locks a parent row, calls
  `full_clean()`, then saves. Example: `EmployeeProjectAssignment`.
- For effective dates extend `EffectiveDatedModel`. Overlaps are rejected and started versions cannot
  change. Example: `ProjectStatusRule`.
- Link people data to `CompanyMembership`, not `User`. Use `PROTECT` where history must survive.
- Use `TextChoices` for states, `DecimalField` for fractions, and `version =
  PositiveIntegerField(default=1)` when a client can edit the row.
- Copy facts that must not change later into a JSON snapshot. Example: `approval_owner_snapshot`.

## Services

- One function per business action, keyword-only arguments, `@transaction.atomic`. Best short example:
  `approve_record` in `apps/work_logs/approvals.py`.
- Order inside a function: find the row in the caller's scope, lock in the documented order (see
  [domain.md](domain.md)), read again, check version, change, `version += 1`, save with
  `update_fields`, write the audit event in the same transaction.
- Include `updated_at` in `update_fields`, or it will not change.
- Validate free text again in the service when the admin can also call it. Example:
  `_validated_audit_reason` in `services.py`.
- Use `current_time()` and `company_today(company)` from `services.py` for business time.
- Mail that may fail quietly goes through `transaction.on_commit`. Example:
  `schedule_approval_email_delivery` in `apps/accounts/services.py`. Rejection mail is different on
  purpose: it is sent inside the transaction, and a failure undoes the rejection.

## Serializers

- Use plain `Serializer` classes for input and `ModelSerializer` for output. Examples:
  `WorkInOfficeCreateSerializer`, `ApprovalWorkInOfficeRecordSerializer`.
- Give each audience its own output serializer. The manager list returns `note_present`, and only the
  detail returns `note`.
- Versions are `IntegerField(min_value=1)`: extend `VersionRequestSerializer`.
- Plain-text fields reject HTML with `strip_tags(value) != value`, as in `validate_note`.
- Validate query strings with a serializer when there is more than one filter:
  `WorkInOfficeListQuerySerializer`, `ApprovalFilterSerializer`.

## Views

- Use `APIView` classes. There are no viewsets, routers or generic views.
- Add `@extend_schema` to every method; the schema must validate. Example:
  `WorkInOfficeDetailView.put` in `apps/work_logs/views.py`.
- Resolve scope first with `membership_for` or `role_membership`. Filter the queryset by that scope
  before `get_object_or_404`, so another user's row looks missing.
- Never accept an employee, company or actor ID from the client as authority.
- Use `select_related` for lists. `test_target_size_approval_queues_do_not_add_per_row_queries` shows
  how query counts are tested.

## Errors

| Situation | Raise in service | Response |
| --- | --- | --- |
| Serializer failure | none | `400` with field keys |
| Business rule failure | Django `ValidationError` | `400 {"detail": error.messages[0]}` |
| Missing or stale version, duplicate date | `RuntimeError` or a view check | `409 {"detail": ...}` |
| Wrong role on a read | `ValidationError` from `role_membership` | `403` |
| Outside scope | none | `404`, or `400` on approval decisions |
| Approve or reject after the claim was decided | `RuntimeError` | `409` |
| Unexpected failure | anything | `503` through `safe_failure_response` |

- Use `error.messages[0]`, not `str(error)`.
- `safe_failure_response` logs only the error class. Never log notes, reasons, emails, codes or file
  URLs. It is defined three times; import the one in `apps/work_logs/views.py`.

## Permissions

The defaults in `REST_FRAMEWORK` already require a session and an active membership. Add role and
ownership checks in the view and again, after locking, in the service. Example:
`_locked_actor_scope` in `approvals.py`.

## Pagination

DRF pagination is not configured. Two shapes exist:

- Array plus an `X-Has-Next` header: `ApprovalQueueView`, `ApprovalOwnershipQueueView`.
- `{"results": [...], "next_page": n | null}`: `audit_timeline_page`. Prefer this for new endpoints.

Read the page number with `positive_page_number`.

## Searching people

Compare `fold_text` from `apps/common/text.py` on both sides, so "nguyen" finds "Nguyễn" on every
database. Example: `_members_matching` in `approvals.py`. Never log the search text: query strings are
already kept out of the gunicorn access log (`gunicorn.conf.py`), application logs (`RequestIdFilter`) and
Sentry (`drop_query_string`).

## Private files

Pass uploads through `sanitize_image` in `apps/common/images.py`, store them in `storages["private"]`, and
stream them from a view that checks access. Never return a storage URL. S3 opens lazily, so read the file
before you audit a view. Name files `<folder>/<32 hex digits>.jpg`: the Sentry filter in
`config/settings/base.py` masks exactly that form.

## URLs

Paths live in `apps/<app>/urls.py`, end in a slash and have a kebab-case `name`. Put fixed
`approvals/<int:pk>/...` paths before `approvals/<int:pk>/<str:action>/`, which matches any single
word.

## Django Admin

- Extend `AuditedAdmin` in `apps/work_logs/admin.py`. It scopes rows to HR's companies and writes
  `work_logs.admin_saved` and `work_logs.admin_deleted`. Set `company_lookup` when the company is not a
  direct field, as in `EmployeeScopedAdmin`.
- Its foreign-key dropdowns are not company-scoped. Override `formfield_for_foreignkey` as
  `WorkInOfficeRecordAdmin` does.
- Actions that need a reason use `reason_confirmation` and the template
  `admin/work_logs/wio_action_confirmation.html`. Example: `reverse_approved_records`.
- When a service owns the write, `save_model` calls the service instead of `super()`.

## Migrations

- Django-style numbered files with a descriptive name. `work_logs` has no `0007`; `0008` depends on
  `0006`. This is intended, do not fill the gap.
- Data migrations use `apps.get_model`, work in batches and write audit events when they change
  records. Example: `work_logs/0010_repair_company_local_cutoffs`.
- Ruff skips migrations. Check drift with the command in [testing.md](testing.md).
- Only one agent at a time should add a migration to an app, or the numbers will collide.
