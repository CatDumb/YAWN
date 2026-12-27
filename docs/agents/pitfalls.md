# Pitfalls

Confirmed in the code, or by running it, on 2026-12-28 unless marked as inferred.

## Open gaps

These are present now. Check whether they are still there before relying on this list.

1. **The Administration link has no target in the frontend.** `AppShell` links to `/admin/` on the
   frontend origin, and Next.js has no such route or rewrite. It works only behind a proxy that sends
   `/admin/` to Django (inferred).
2. **HR cannot close a reopened period from the browser.** Only the `finalize_fiscal_period` command
   does it.
3. **The purge notice can repeat.** `notify_planner_purge` stops at the first failed address, and the next
   daily run mails everyone again. It stops after one complete run or at the cutoff.
4. **Reports and Dashboard still have text for automatic self-approval** (`selfApprovalExplanation`).
   The API always returns `self_approval_applies: false`.

## Backend

- **Approved records are immutable only in `clean()`.** `WorkInOfficeRecord.save()` does not call it, so
  a direct `save()` or `.update()` changes an approved record. Go through the services.
- **Changing the review state must keep `approval_method` in step.** A check constraint requires it for
  `approved` and forbids it otherwise.
- **`str(ValidationError)` looks like `"['message']"`.** The planner's preview and create views return
  this form to users. Use `error.messages[0]`.
- **There are several clocks.** `current_time()` respects `WIO_FIXED_NOW`. Finalization, lifecycle, model
  validation and `report_for` call `timezone.now()` or `timezone.localdate()` directly. Under the
  end-to-end settings they disagree.
- **`company_today()` without a company uses `settings.TIME_ZONE`.** Pass the company.
- **Employees see all audit metadata for their record.** Do not put storage keys, file URLs, another
  person's private data or internal notes in `metadata` for a `WorkInOfficeRecord` event.
- **Correction events already store notes.** `save_record` writes `note`, `previous_note` and
  `rejection_reason` into the metadata when a rejected record is corrected. `mvp-plan.md` forbids notes
  in audit metadata, so do not copy this. The record detail page displays these fields.
- **`WorkInOfficeRecordSerializer` exposes the owner snapshot**, including HR's assignment reason, to the
  employee.
- **A failed rejection email cancels the rejection.** `reject_scoped_record` sends it inside the
  transaction, so an SMTP outage returns `503` and holds locks for up to the mail timeout. Do not copy
  this for endorsements or evidence.
- **A new `<str:action>` needs an entry in `ApprovalDecisionView`.** A fixed path placed after that route
  is never reached.
- **Snapshots hold JSON integers.** `approval_owner_snapshot__membership_id=manager.pk` works;
  comparing with a string does not. No foreign key protects these IDs.
- **Admin model permissions are not what they look like.** `AuditedAdmin` ignores Django model
  permissions and uses the HR membership. A new admin class that skips it falls back to them.
- **A period reopen clears finalization checkpoints.** Any new finalization step must be safe to repeat,
  and must be added to `steps` in `run_finalization`.
- **`EmployeeBaseLocationAssignment.save()` also updates `CompanyMembership.base_location`.** The dated
  row is the source; the membership field is a cached current value.
- **Setting `Project.base_location` or `CompanyMembership.base_location` in code still moves past ratios**
  for days without a dated row. Django Admin blocks it for existing rows. Add a dated assignment.

## Frontend

- **Decision failures look the same.** The approvals page shows "Claim changed" for any failed response,
  including `400`, `403` and `503`.
- **Approval audit labels are partial.** `auditActionLabel` in the approvals page knows six events. Others
  show as "Claim updated". The record detail page has its own, longer list.
- **Backend messages are English.** 4xx `detail` text is shown unchanged to Vietnamese users. Map known
  cases to message keys.
- **`new Date("YYYY-MM-DD")` is UTC.** Existing code adds `T00:00:00` for local display. Take today's date
  from `/api/v1/work-in-office/meta/`, not from the browser.
- **i18n checks skip new feature folders** until they are added to `phase3Roots`.

## For Phase 6

- `STORAGES["default"]` has no `MEDIA_ROOT`, so a file field without an explicit storage would write into
  the working directory (inferred).
- A new review state needs a line in `with_purge_after` (`apps/evidence/models.py`), or its images are kept
  for ever. Any new write to an `expired_pending` record moves its deadline, because expiry has no
  timestamp of its own and `updated_at` stands in.
- Session authentication parses the request body for its CSRF check, before the view method runs. Refuse
  a large body in `dispatch`, as `RecordEvidenceView` does.
- DaisyUI turns a `figure` inside a `card` into a flex row.
- Daily deletion has to go in the `cleanup` loop or another scheduler. Give it its own line ending in
  `|| echo ...`, so that one failure does not skip the rest.
- Deleting a draft deletes the record row. A database cascade does not remove objects from storage, so
  the file needs its own cleanup.

## Documents that disagree with the code

The code is right in each row.

| Document | Says | Code |
| --- | --- | --- |
| `ROADMAP.md`, `phase_3_docs/overall.md` section 10 | Expected days are summed and rounded up to a whole day. | Raw sum. Only the percentage is rounded up. The subphase 3.1, 3.2R and 3.4 plans match the code. |
| `phase_3_docs/overall.md` status and section 0 | Subphases 3.3 to 3.8 are not implemented. | They are implemented. |
| `phase_3_docs/overall.md` section 0, `subphase-3.8-release-evidence.md` | The WIO browser test was removed. | `tests/e2e/work-in-office.spec.ts` exists. |
| `phase_3_docs/overall.md` sections 4 and 9 | `/approvals` is for managers only. | HR also uses it, for claim ownership. |
| `phase_3_docs/overall.md` section 18 | HR reads the audit trail in Django Admin. | `AuditEvent` is not registered there. |
| `phase_3_docs/overall.md` section 20 | `/reports/ratio/`, `/reports/ratio/export/`, `/intentions/`. | `/reports/`, `/reports/csv/`, `/planner/`. |
| `phase_3_docs/overall.md` sections 4 and 14 | Theme and language controls before sign-in; validation is translated. | The sign-in screens have neither control and are English. API messages and ledger reasons are English. |
| `backend/README.md` layout, `TECHSTACK.md` | Endorsements exist in `apps/work_logs` and the API. | They do not. |
| `ROADMAP.md` Phase 8 | Languages and theme switch are future work. | Built in Phase 3. |
| `docs/testing.md` | `scripts/check.ps1` is the full local gate. | It skips `i18n:check` and end-to-end tests. |
| `docs/testing.md`, `TECHSTACK.md` | Vitest covers frontend utilities. | It also covers pages and components. |
| `docs/admin-user-lifecycle.md` action table | Lists five actions. | There is a sixth: deactivate memberships. |
| `README.md` | Links `recap.md` and lists `infra/`. | Neither exists. |

**Phase order conflict between documents.** `ROADMAP.md` puts endorsements in Phase 5 and evidence with
seats in Phase 6. `phase_3_docs/overall.md` section 23 puts seats in Phase 5 and evidence with
endorsements in Phase 6. `mvp-plan.md` settles this in favor of `ROADMAP.md`.
