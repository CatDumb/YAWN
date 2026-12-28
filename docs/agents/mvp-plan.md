# MVP build plan: Phases 4 to 6

Scope authority for the remaining MVP. `decisions.md` holds the owner's rules. Where this file is
silent, follow `ROADMAP.md`, then existing code patterns.

`phase_3_docs/overall.md` section 23 swaps the content of Phases 5 and 6. Both orders end at the same
MVP, so this plan keeps the `ROADMAP.md` numbering.

## Rules for every phase

- Scope every query by the caller's single active membership. Return 404 for records outside scope.
- Lock with `lock_wio_period` before changing anything that belongs to a WIO record, and use the
  record `version` for conflict detection where the record itself changes.
- Write an audit event for every state change. Never put notes, file names, storage keys, or email
  addresses in audit metadata.
- None of these features may change `review_state`, credit, or ratios, except approval itself.
- All UI copy goes through the `en` and `vi` catalogs. Every control works by keyboard.
- Each feature needs backend tests for permission, cross-company access, state, and conflict cases,
  frontend tests for the main flow and the failure state, and one browser journey.

## Phase 4: Manager workflow

1. **Queue filters.** The manager queue accepts employee search, work-date range, and
   "reconciliation period only". Filters combine and survive pagination. Report whether a next page
   exists.
2. **Batch approval.** A manager selects up to 50 visible claims and approves them in one action.
   Each item carries its own version and succeeds or fails alone; the response lists each result.
   No batch rejection: every rejection needs its own reason.
3. **Decision history.** A manager can list claims they decided, newest first, with the same filters
   plus outcome. Read-only.
4. **Rejection reasons.** The dialog offers a few localized preset reasons that fill the editable
   text field. The stored value stays free text.
5. **Assignment administration for HR/admin.** An in-app page lists active employees with their
   current and upcoming manager, and highlights employees with none. HR can assign or change a manager
   from a chosen date and end an assignment. `ManagerAssignment` rules (no overlap, started
   assignments immutable) stay as they are. Changing a manager does not silently move claims that are
   already pending; the page says so and links to the ownership queue.

Not included: saved views, team metrics, exports (Phase 7).

## Phase 5: Endorsements

New Django app `apps/endorsements`.

- The owner of an in-office record tags up to 5 active colleagues from the same company, while the
  record is `draft`, `rejected`, `pending`, or `pending_assignment`. Self-tagging is refused.
- Colleague search needs at least 2 characters and returns at most 10 results with id and display
  name only.
- States: `requested`, `endorsed`, `withdrawn`. The tagged colleague may endorse, withdraw, and
  endorse again until the record's fiscal period stops accepting changes. The owner may remove a tag
  only while it is `requested`.
- A request becomes visible to the colleague only after the record is submitted.
- The colleague sees the owner's name, the work date, and "In office". Never the note, review state,
  rejection reason, or evidence.
- The owner and the manager who owns the approval see endorsement names, states, and history. The UI
  says endorsements are a signal and do not approve the claim.
- If a record stops being in-office or its draft is deleted, its tags go too.

## Phase 6A: Evidence

New Django app `apps/evidence`.

- The record owner attaches up to 3 images while the record is `draft` or `rejected`, by file or
  webcam. JPEG, PNG, or WebP, at most 5 MB each.
- Every image passes through `apps.common.images.sanitize_image`, which re-encodes it and drops
  metadata such as GPS position. Never store or serve the original bytes.
- Files live in the `private` storage alias (`STORAGES` in settings) under a random key. There is no public URL.
- Images are served only by an authenticated Django endpoint with `Cache-Control: private, no-store`
  and `X-Content-Type-Options: nosniff`. This replaces the signed URLs in `TECHSTACK.md`: a signed URL
  can be forwarded, and its use cannot be audited per person.
- Allowed viewers: the owner, the manager who owns or decided the claim, and HR/admin of the same
  company. Endorsers never see evidence. Every view by someone other than the owner is audited.
- At most 20 uploads per person per hour, counted in the database so it holds across workers.
- Retention: the deadline is 90 days after final approval, rejection, or expiry. Undo and
  resubmission clear it. An idempotent `purge_expired_evidence` command deletes the file first, then
  marks the row deleted and audits it. Metadata remains. Run it from the Compose `cleanup` service.
- Legal hold: HR/admin places or releases a hold on a record in Django Admin with a reason. Held
  evidence is never purged and cannot be removed by the owner.
- Deleting a draft deletes its files. A failed database write must not leave an orphan file, and a
  failed file delete must be retried by the next purge.
- Webcam: ask for the camera only after an explicit click, show a preview with retake, and stop the
  camera on capture, cancel, and unmount. Denied or missing camera falls back to file upload.

## Phase 6B: Seats

New Django app `apps/seating`.

- HR/admin manages floors (name, base location, order, active, optional plan image) and seats (label,
  position in percent of the plan, active) in an in-app editor. Seats can be placed by click and also
  by typing coordinates, so the editor works without a mouse.
- Plan images pass through `sanitize_image` and are served by an authenticated endpoint.
- An employee picks one seat per date, from today to 14 days ahead, on days that are eligible for
  them. Database constraints enforce one seat per person per date and one person per seat per date.
- Picking another seat for the same date moves the booking atomically. Past bookings are read-only.
- Colleagues in the same company see who holds a seat. Planner intentions stay private and never
  appear here.
- Retiring a seat or floor releases its future bookings with an audit event, after the editor shows
  how many are affected.
- The map has an equivalent list view. The WIO record form shows the seat held for that date and links
  to the seat page. A seat never proves attendance and never affects credit.
