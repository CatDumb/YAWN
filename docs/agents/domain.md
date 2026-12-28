# Domain rules

"WIO" means work-in-office. "Record" and "claim" both mean `WorkInOfficeRecord` in
`backend/apps/work_logs/models.py`; a claim is a submitted in-office record.

## Record

- One record per employee membership and `work_date`, enforced by a unique constraint.
- `location_choice`: `in_office`, `not_in_office`, or null (drafts only).
- `note` is the employee's note, allowed only for `in_office`. `approver_note` holds the manager's
  rejection reason, despite its name.
- `assignment_snapshot`, `policy_snapshot`, `approval_owner_snapshot` and `approved_by_snapshot` are
  JSON copies taken at write time.

| State | Meaning | Employee can edit |
| --- | --- | --- |
| `draft` | Reserves the date. | yes, and delete |
| `pending` | Waits for the snapshotted manager. | no |
| `pending_assignment` | No effective manager. Waits for HR. | no |
| `approved` | Earns one day of credit. | no |
| `rejected` | Must be corrected before `correction_deadline`. | yes, not back to draft |
| `not_required` | Not in office. No approval. | yes, inside the normal date window |
| `expired_pending` | Unresolved at final cutoff. No credit. | no |

Locked states are in `WorkInOfficeRecord.is_locked`.

## Transitions

| From | To | Function | Actor |
| --- | --- | --- | --- |
| none, `draft` | `draft` | `save_record(save_as_draft=True)` | employee |
| `draft` | deleted | `save_record(delete_draft=True)` | employee |
| none, `draft`, `not_required`, `rejected` | `pending` or `pending_assignment` | `save_record` with `in_office` | employee |
| none, `draft`, `not_required`, `rejected` | `not_required` | `save_record` with `not_in_office` | employee |
| `pending` | `approved` | `approve_record` | owning manager |
| `pending` | `rejected` | `reject_scoped_record`, then `reject_record` | owning manager |
| `approved` | `pending` | `undo_approval`, within 10 seconds | approving manager |
| `pending_assignment`, `pending` | `pending` with a new owner | `assign_pending_record`, reason required | HR |
| `approved` | `pending` or `pending_assignment` | `reverse_approved_record`, reason required | HR in Django Admin |
| `expired_pending`, in a reopened period only | `pending` or `pending_assignment` | `reverse_approved_record`, reason required | HR in Django Admin |
| `pending`, `pending_assignment` | `expired_pending` | `expire_pending_for_period` | finalization |

HR can also create or correct a record older than yesterday in Django Admin. This calls `save_record`
with `override_reason`.

Self-approval is legacy. `ApprovalMethod.SELF_APPROVED`, `undo_self_approval` and its endpoint still
exist, but no current code path creates a self-approved record. Managers and HR need approval too
(`test_privileged_submission_still_requires_manager_approval`).

## Dates and deadlines

- Employees may submit today or yesterday in the company time zone (`validate_record_date`).
- Weekends, holidays, approved leave and remote-work exceptions are not eligible
  (`eligibility_reasons`).
- A rejected record can be corrected until the end of the next company day, never after the period
  cutoff unless the period was reopened. HR can extend it by one day in Django Admin.
- Correcting a rejected record to `in_office` checks eligibility again, but not the today-or-yesterday
  window. Correcting it to `not_in_office` skips both.
- Dates on or before a transition baseline cutoff are closed.

## Versions and locks

- Records, intentions, preferences and transition baselines have an integer `version`. Clients send
  the version they read. Every write adds one. A missing or stale version returns `409`.
- Services raise `RuntimeError("stale")` for a version or identity conflict and Django
  `ValidationError` for a broken rule.
- Lock order for WIO writes: company, fiscal period, user, membership, record. `lock_wio_period` does
  the first two and rejects a final or past-cutoff period. Do not lock a record first.
- After locking, services read the row again and compare it with the identity seen before the lock.
  `_locked_scoped_record` and `_locked_actor_scope` in `approvals.py` are the short examples.

## Fiscal periods

- States: `upcoming`, `active`, `reconciliation`, `final`. Periods cannot overlap. One may be active.
- `reconciliation_cutoff` defaults to the end of the company day 14 days after `end_date`.
- Nobody edits the state by hand: it is read-only in Django Admin. After `upcoming`, the company and
  start date are read-only too, and the period cannot be deleted there. Saving a period in Django Admin and the daily job both derive it.
- `advance_fiscal_period_states` saves the date-derived state. Becoming active requires complete rule
  coverage for all three assignment statuses.
- `run_finalization` runs three checkpointed steps: expire unresolved claims, freeze one
  `FinalizedLedgerRevision` per member, inactive ones included, purge planner data. Then it sets
  `final`. `input_versions` holds the IDs of the inputs used. An inactive member whose ledger cannot be
  calculated is skipped and listed in the step metadata; for an active member this is an error.
- A final period blocks all WIO and approval writes. Only `reopen_fiscal_periods` can reopen it, with
  a reason. Finalizing again creates a linked successor revision. The daily job skips reopened periods,
  so HR must use the Django Admin action `finalize_period`, or an operator must run
  `finalize_fiscal_period <id>`. The job also needs its own `work_logs.finalization_scheduled` event,
  written in the 14 days before the cutoff. The admin action requires a reason, and
  `work_logs.period_finalized` then holds the actor and the reason.
- Reports for a final period read the frozen ledger, not live records. New data that a frozen report
  must show has to be added to `_as_json_day` in `reports.py`, with a default for old revisions.

## Ratio

`calculate_ratio` and `ratio_ledger` in `ratio.py`:

- Each eligible day adds its rule's `expected_fraction` to the denominator.
- Ratio is `approved days / raw expected sum`. The sum is not rounded to a whole day.
- The percentage is rounded up to two decimals (`percentage_up`) and is not capped.
- A zero denominator shows `N/A`.
- Assignment status is `benched` without a project, `same_base` when employee and project locations
  match, otherwise `different_base`. All three inputs are effective-dated.
- A day without a dated base location uses the current one. Before that
  current one changes, `set_current_base_location` gives every uncovered earlier day a dated row with
  the old location, so past ratios do not move. For an employee without a location that row is empty;
  people cannot enter an empty one. Never update `base_location` in another way.
- A started or used assignment, rule or location can only get an end date of today or later.
- A missing rule on an eligible day raises `ValidationError`.
- A second "self-submitted" stream uses the same denominator and counts every submitted in-office
  claim: `pending`, `pending_assignment`, `approved`, `rejected`, `expired_pending`.
- A `WioTransitionBaseline` adds its target to the denominator and its achieved days to the
  self-submitted stream only. It gives no approved credit.

Endorsements, evidence and seats must not change any of these numbers.

## Approval ownership

- `save_record` stores the manager effective on the **work date**, found by `effective_manager`, as
  `approval_owner_snapshot = {"membership_id", "assignment_id"}`. After an HR assignment the keys are
  `membership_id`, `assigned_by_membership_id` and `assigned_reason`.
- Queue, count, detail and decisions use that snapshot through `scoped_pending`. Later assignment
  changes do not move existing claims.
- The manager must still be active and still have the manager role when acting.
- Nobody owns or decides their own claim. `effective_manager`, `assign_pending_record`,
  `reverse_approved_record` and `scoped_pending` all exclude the claimant.
- Approving or rejecting a claim that has left `pending` returns `409`. A claim that belongs to someone
  else returns `400`. Detail returns `404` for both. The timeline stays visible to the snapshotted manager after the decision.
- `ManagerAssignment` rows cannot overlap for one employee. After they start, only the end date can
  change, and only to today or later.
- Queue order: claims from a reconciliation period first, then oldest submission. Page size is 50.
- `approve_batch` approves up to 50 claims, each in its own transaction and in primary-key order. Each
  item reports `approved`, `changed`, `refused` or `failed`. The page offers no undo after a batch.
- Decision history (`decision_events`) reads the manager's own approve and reject audit events, not the
  record state. `ended_by` names the first later event that ended the decision. `record_id` is null when
  the claim no longer belongs to that manager; otherwise the page links its evidence and endorsements.
- HR changes assignments in `assignments.py`. A new assignment is open-ended and ends the previous one
  the day before. A current manager stays through today, so a replacement starts tomorrow at the
  earliest; someone without a manager can get one from today. Upcoming assignments can be cancelled.
- A claim uses the manager of its work date. A claim for yesterday, sent after a first assignment that
  starts today, still goes to the ownership queue.

## Planner privacy

- `WorkIntentionSeries` and `WorkIntentionOccurrence` belong to one employee. No other role can read
  them in the product, and the models are not registered in Django Admin.
- Intentions never add ratio credit and never appear in reports or CSV.
- Changes write no `AuditEvent`. Only the purge notice does, without content. Logs contain only an error class.
- Finalization deletes them.
- Every save creates a series that holds the note, even for one date. A series is deleted with its last
  occurrence (`delete_empty_series`).
- Planner writes lock the employee's membership row first (`lock_planner`), so two saves for the same
  date cannot collide. The purge locks the company's memberships first too, ordered by user and
  membership. Never lock intentions before their membership: finalization would deadlock.

## Plan coverage

`projection` in `planner.py` counts whole office days over the full active period. It never changes the
verified ratio.

- An **open date** is an eligible date from company today to the period end without an approved record.
- **Approved days** is the approved credit in the period, exactly as in the verified ratio.
- **Minimum covered days** is approved days plus open dates with a Firm Office intention.
- **Maximum covered days** is the minimum plus open dates with a Flexible Office intention.
- **Expected** is the raw sum of expected fractions for the whole period. It is not rounded.
- **Gap** is expected minus maximum covered days, never below zero.
- **Unplanned eligible days** are open dates without any intention. Home counts as planned.

Past and excluded intentions count for nothing. Pending claims are not covered days until approved.
Example: 10 eligible days at 0.60 expect 6.00. One approved day, two Firm days and one Flexible day
cover 3 to 4 days and leave a gap of 2.00.

## Seats

- `SeatBooking` has two unique constraints: one seat per person per date, one person per seat per date.
- Booking is open from today to 14 days ahead in company time, on days without `eligibility_reasons`.
  Release is also allowed on days that became ineligible. Past bookings are read-only.
- Lock order: company (HR edits only), user, membership, floor, booking. Every booking and edit locks the
  floor, so a retirement and a booking cannot interleave.
- A second choice for a date updates the same row. A lost race returns `409` with the current map.
- Bookings of an inactive membership or user stay stored, but are hidden, not counted, and released when
  someone else picks the seat.
- Retiring a seat or floor releases bookings from today onward. The client sends the count it showed
  (`expected_releases`); a different count returns `409`.
- Colleagues get full names only, for today and later. Past days show only the caller's own seat.
- Seats never read or change WIO records, planner data, credit or ratios.

## Endorsements

`apps/endorsements`. One `Endorsement` per record and colleague, state `requested`, `endorsed` or
`withdrawn`. All writes are in `services.py` and take the `lock_wio_period` lock first.

- The owner tags up to 5 active colleagues on an in-office record in `draft`, `rejected`, `pending` or
  `pending_assignment`, and may remove a tag only while it is `requested`.
- The colleague may set `endorsed` or `withdrawn` at any time until the period stops accepting changes.
  `withdrawn` straight from `requested` is a decline; the UI labels it so from the history.
- `visible_requests` is the colleague's privacy boundary: no drafts, in-office only.
  `EndorsementRequestSerializer` is everything they see: owner name, work date, "In office", their own
  answer. The record's review state never shows.
- `save_record` calls `clear_tags` when a draft is deleted or a record is saved as anything but
  in-office. Any new path that does either must call it too.
- Tags stay when a claim is approved, rejected, expired or reassigned, and when the owner or the
  colleague is deactivated. The current approval owner reads them; HR has no view.
- Colleague search never returns an email address. People who share a name also get their base
  location, and only if that ties, the last letters of the part before "@".

## Evidence

- The owner adds or removes images while the record is `draft` or `rejected`: at most 3 per record, 20
  uploads per hour (failed and removed ones count). The record `version` does not change.
- Viewers: the owner; the manager in `approval_owner_snapshot`; HR of the company. Others get `404`. Anyone
  but the owner sees an image only when it was stored before the last submission, by the owner or by an HR
  override, and never on a `not_required` record. A legal hold does not grant viewing.
- The retention deadline is never stored. `with_purge_after` in `apps/evidence/models.py` derives it from
  the record's state and timestamps: 90 days after `approved_at`, `rejected_at` or expiry, 90 days after
  the last change to a draft, at once for `not_required`, and none while a decision is open.
- An upload commits its row first, then writes the file, then sets `stored_at`. A deletion commits
  `delete_requested_at` first, then deletes the file, then sets `deleted_at`. The purge finishes either
  one after an interruption. Rows stay after their file is gone.
- An `EvidenceHold` keeps the images and blocks removal and draft deletion. It cannot bring back a deletion
  that is already committed. Purge and hold both lock the record row first.

## Audit events

`AuditEvent` in `apps/audit/models.py` has `actor`, `event_type`, `target_type`, `target_id` and
`metadata`. For a WIO record use `audit_record`, which adds work date, actor role, company, version and
optional reason.

Who sees record events: the employee gets the full raw `metadata` (`AuditEventSerializer`). The
snapshotted manager gets only `actor_role`, `reason`, `revision`, `from_state` and `to_state`
(`ManagerAuditEventSerializer`).

Written by current code:

- Auth: `auth.otp_login_succeeded`, `auth.logout`
- Accounts: `accounts.user_disabled`, `accounts.user_enabled`, `accounts.access_request_approved`,
  `accounts.access_request_rejected`, `accounts.membership_deactivated`,
  `accounts.membership_reactivated`
- Manager assignment page: `accounts.manager_assigned`, `accounts.manager_assignment_ended`,
  `accounts.manager_assignment_cancelled`
- Accounts admin forms (memberships, manager assignments, companies): `accounts.admin_saved`,
  `accounts.admin_deleted`
- Record, employee: `work_logs.record_draft_saved`, `work_logs.record_draft_deleted`,
  `work_logs.record_submitted`, `work_logs.record_not_in_office`,
  `work_logs.record_not_in_office_updated`, `work_logs.record_resubmitted`,
  `work_logs.record_rejection_corrected_not_in_office`
- Record, manager: `work_logs.record_approved`, `work_logs.record_rejected`,
  `work_logs.approval_undone`
- Record, HR: `work_logs.record_pending_assignment_resolved`, `work_logs.record_pending_reassigned`,
  `work_logs.approval_reversed_by_admin`, `work_logs.expired_claim_restored`,
  `work_logs.record_older_date_overridden`,
  `work_logs.rejection_correction_extended`
- Period: `work_logs.period_state_advanced`, `work_logs.finalization_step_completed`,
  `work_logs.record_expired_pending`, `work_logs.period_finalized`, `work_logs.period_reopened`,
  `work_logs.finalization_scheduled`, `work_logs.planner_purge_notified` (one per person told, with only
  the membership ID; it stops a second notice)
- Baseline: `work_logs.transition_baseline_created`, `work_logs.transition_baseline_updated`,
  `work_logs.transition_baseline_corrected`
- Seating: `seating.seat_booked`, `seating.booking_moved`, `seating.booking_released` (with `cause`),
  `seating.floor_created`, `seating.floor_updated`, `seating.floor_retired`, `seating.floor_restored`, the same
  four for `seating.seat_*`, `seating.floor_plan_saved`, `seating.floor_plan_removed`
- Endorsements: `endorsements.requested`, `endorsements.endorsed`, `endorsements.withdrawn`,
  `endorsements.removed` (with `cause`). Their target is `endorsements.Endorsement`, not the record, so
  they never appear in a record timeline. The endorsement API returns only state and time from them.
- Admin forms: `work_logs.admin_saved`, `work_logs.admin_deleted`

- Evidence: `evidence.image_added`, `evidence.image_removed` (by the owner), `evidence.image_deleted`
  (file gone), `evidence.image_viewed` (by anyone but the owner), `evidence.hold_placed`,
  `evidence.hold_released`. They target the image or hold, not the record, so employees and managers do
  not see them or the hold reason in the record timeline.

Legacy or migration only: `work_logs.self_approval_undone`,
`work_logs.self_approval_migrated`, `work_logs.self_approval_migration_reverted`,
`work_logs.pending_assignment_migrated`, `work_logs.fiscal_cutoff_timezone_repaired`. Two names are only
read, never written: `work_logs.pending_owner_migrated` and `work_logs.record_self_approved` (its branch
in `save_record` cannot be reached).

Names such as `approval_decision_failed` passed to `safe_failure_response` are log messages, not audit
events.
