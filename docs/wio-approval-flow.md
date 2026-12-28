# WIO approval and audit streams

YAWN reports two WIO streams over the same expected-day denominator. They are deliberately separate: **Approved** is official credit, while **Self-submitted** is an employee audit trail for comparing YAWN with a later official system. This change does not import or reconcile any external system.

## Roles and states

Employees submit an in-office claim to their effective line manager. It is `pending`, or `pending_assignment` when no effective manager exists, until a manager approves or rejects it. Manager approval records `approval_method: manager_approved`.

Line managers and HR/admin follow the same path: another person must approve their claims. Nobody can own or decide their own claim. A claim whose only effective manager is the claimant goes to `pending_assignment`, and HR/admin cannot assign it back to that person. New records never get `approval_method: self_approved`; the value remains only for old data.

The first decision on a claim wins. A second approve or reject returns `409`, like a stale version.

A rejected claim can be corrected until its deadline. Correcting it to **In office** checks the date again, so a day that has since become a holiday or approved leave is refused. Correcting it to **Not in office** is always possible.

## Cutoff and reopening

At the reconciliation cutoff, unresolved claims become `expired_pending`. After HR/admin reopens the fiscal period, the Django Admin action **Reverse approved or expired records for audited correction** returns an expired claim to its manager, or to `pending_assignment`, with a required reason. Rejections in a reopened period get the normal one-day correction deadline. The daily jobs never close a reopened period; when corrections are done, HR/admin uses the Django Admin action **Finalize selected period after its cutoff**, which shows the consequences and requires a reason.

`draft` and `not_required` claims receive no credit. In-office claims in `pending`, `pending_assignment`, `approved`, `rejected`, and `expired_pending` count in the self-submitted stream; only `approved` counts in the Approved stream.

## Formulas and legacy treatment

For each report range:

```text
Approved ratio       = approved in-office credit / expected-day denominator
Self-submitted ratio = submitted in-office credit / same expected-day denominator
```

Both displayed percentages are uncapped and round upward independently. Their balances are calculated independently against the same expected total. A legacy carry-forward row adds its target to the shared denominator and its achieved credit to the Self-submitted stream only, because nobody reviewed those days in YAWN.

## Legacy self-approval correction window

This applies only to old self-approved records. For ten server-timed seconds after a self-approval, the record owner can use `POST /api/v1/work-in-office/{id}/undo-self-approval/` with its current `version`. It returns the record to `draft`, keeps the date, location, and note for correction, clears approval metadata, increments the version, and records an audit event. Invalid or expired requests return `400`; stale versions return `409`; other users cannot discover the record through this endpoint.

Manager approval undo has its own ten-second window and is limited to manager-approved records. Migrated self-approved records are outside this short undo window.

## API and CSV

Report and dashboard responses retain the Approved fields and add `self_submitted_days`, `self_submitted_ratio_display`, `self_submitted_percentage`, `self_submitted_balance`, and `self_approval_applies`, which is always `false`. Ledger rows add `self_submitted_credit` and `approval_method`.

CSV exports include self-submitted credit, review state, approval method, and source after the existing Approved credit column. New finalized revisions persist both credits and the IDs of the assignments, base locations, policy rules and record versions they used. Older frozen revisions derive a missing self-submitted value from their frozen review state; existing frozen JSON is never rewritten.
