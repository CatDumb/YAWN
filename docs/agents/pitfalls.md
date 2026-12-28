# Pitfalls

Confirmed in the code, or by running it, on 2026-12-28 unless marked as inferred.

## Open gaps

These are present now. Check whether they are still there before relying on this list.

1. **A manager can approve their own claim after an HR assignment.** `assign_pending_record` does not
   check that the chosen manager is not the claim's employee. A probe assigned a manager to their own
   claim, and `approve_record` accepted it.
2. **HR cannot page the ownership queue in a browser.** The page reads `X-Has-Next`, but Django does not
   send `Access-Control-Expose-Headers`, so a cross-origin script gets null and
   the page never offers "Next".
   Same-origin component tests do not show this. Fix with `CORS_EXPOSE_HEADERS` or a body field.
3. **Manager assignments and companies are not audited.** `ManagerAssignment` and `Company` use plain
   `admin.site.register`. HR staff get `403` there unless someone grants Django model permissions, and
   users with those permissions see all companies.
4. **Nothing runs the fiscal commands on a schedule.** Period states change only when someone runs
   `advance_fiscal_periods`.
5. **The Administration link has no target in the frontend.** `AppShell` links to `/admin/` on the
   frontend origin, and Next.js has no such route or rewrite. It works only behind a proxy that sends
   `/admin/` to Django (inferred).
6. **Expired claims cannot be recovered.** After a period is reopened, no service or admin action moves a
   record out of `expired_pending`: it is locked, is not assignable, and is not reversible.
7. **Reports and Dashboard still have text for automatic self-approval** (`selfApprovalExplanation`).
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
- **A second decision on a claim returns `400`, not `409`.** The claim has left the pending scope before
  the version is compared.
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

## Frontend

- **Decision failures look the same.** The approvals page shows "Claim changed" for any failed response,
  including `400`, `403` and `503`.
- **Approval audit labels are partial.** `auditActionLabel` in the approvals page knows six events. Others
  show as "Claim updated". The record detail page has its own, longer list.
- **Backend messages are English.** 4xx `detail` text is shown unchanged to Vietnamese users. Map known
  cases to message keys.
- **`new Date("YYYY-MM-DD")` is UTC.** Existing code adds `T00:00:00` for local display. Take today's date
  from `/api/v1/work-in-office/meta/`, not from the browser.
- **Date inputs break while typing** when they are controlled and ignore or react to an empty value: a
  half-typed date reads as `""`. With `min` and `max` in one year, Chrome also locks the year and types its
  digits as a month. See the date input in `features/seating/seat-picker.tsx`.
- **i18n checks skip new feature folders** until they are added to `phase3Roots`.

## For Phase 6

- `mvp-plan.md` calls the storage alias `evidence`; `decisions.md` and the settings call it `private`. Use
  `private`.
- `STORAGES["default"]` has no `MEDIA_ROOT`, so a file field without an explicit storage would write into
  the working directory (inferred).
- The 90-day deadline must be cleared on every path that leaves a decided state: `undo_approval`,
  `reverse_approved_record`, and a correction in `save_record`. `mvp-plan.md` names undo and
  resubmission but not reversal by HR.
- Daily deletion has to go in the `cleanup` loop or another scheduler. In that loop commands are joined
  with `&&`, so one failure skips the rest.
- Deleting a draft deletes the record row. A database cascade does not remove objects from storage, so
  the file needs its own cleanup.

## Documents that disagree with the code

The code is right in each row.

| Document | Says | Code |
| --- | --- | --- |
| `docs/wio-approval-flow.md` | Manager and HR claims are approved at once. | They need approval, or wait in `pending_assignment`. |
| `docs/wio-transition-baseline.md`, `docs/wio-approval-flow.md` | Legacy achieved days count in both streams; the example gives 77.09% approved. | Self-submitted only. The same case gives 8.34% approved and 77.09% self-submitted (`test_transition_baseline_carries_into_local_ratio`). |
| `ROADMAP.md`, `phase_3_docs/overall.md` section 10 | Expected days are summed and rounded up to a whole day. | Raw sum. Only the percentage is rounded up. The subphase 3.1, 3.2R and 3.4 plans match the code. |
| `phase_3_docs/overall.md` status and section 0 | Subphases 3.3 to 3.8 are not implemented. | They are implemented. |
| `phase_3_docs/overall.md` section 0, `subphase-3.8-release-evidence.md` | The WIO browser test was removed. | `tests/e2e/work-in-office.spec.ts` exists. |
| `phase_3_docs/overall.md` sections 4 and 9 | `/approvals` is for managers only. | HR also uses it, for claim ownership. |
| `phase_3_docs/overall.md` section 18 | HR reads the audit trail in Django Admin. | `AuditEvent` is not registered there. |
| `phase_3_docs/overall.md` section 20 | `/reports/ratio/`, `/reports/ratio/export/`, `/intentions/`. | `/reports/`, `/reports/csv/`, `/planner/`. |
| `phase_3_docs/overall.md` sections 4 and 14 | Theme and language controls before sign-in; validation is translated. | The sign-in screens have neither control and are English. API messages and ledger reasons are English. |
| `phase_3_docs/subphase-3.3-manager-approval-checklist.md` | A second decision returns a conflict. | `400`. |
| `backend/README.md` layout, `TECHSTACK.md` | Endorsements exist in `apps/work_logs` and the API. | They do not. |
| `ROADMAP.md` Phase 8 | Languages and theme switch are future work. | Built in Phase 3. |
| `docs/testing.md` | `scripts/check.ps1` is the full local gate. | It skips `i18n:check` and end-to-end tests. |
| `docs/testing.md`, `TECHSTACK.md` | Vitest covers frontend utilities. | It also covers pages and components. |
| `docs/admin-user-lifecycle.md` action table | Lists five actions. | There is a sixth: deactivate memberships. |
| `README.md` | Links `recap.md` and lists `infra/`. | Neither exists. |

**Phase order conflict between documents.** `ROADMAP.md` puts endorsements in Phase 5 and evidence with
seats in Phase 6. `phase_3_docs/overall.md` section 23 puts seats in Phase 5 and evidence with
endorsements in Phase 6. `mvp-plan.md` settles this in favor of `ROADMAP.md`.
