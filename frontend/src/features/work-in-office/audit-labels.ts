import { messagesFor } from "../../lib/i18n";

type WorkInOfficeCopy = ReturnType<typeof messagesFor>["workInOffice"];

export function auditActionLabel(eventType: string, copy: WorkInOfficeCopy) {
  const labels: Record<string, string> = {
    "work_logs.record_draft_saved": copy.auditDraftSaved,
    "work_logs.record_draft_deleted": copy.auditDraftDeleted,
    "work_logs.record_submitted": copy.auditSubmitted,
    "work_logs.record_self_approved": copy.auditSelfApproved,
    "work_logs.record_not_in_office": copy.auditNotInOffice,
    "work_logs.record_not_in_office_updated": copy.auditNotInOfficeUpdated,
    "work_logs.record_rejected": copy.auditRejected,
    "work_logs.record_resubmitted": copy.auditResubmitted,
    "work_logs.record_rejection_corrected_not_in_office":
      copy.auditRejectionCorrectedNotInOffice,
    "work_logs.record_approved": copy.auditApproved,
    "work_logs.record_pending_assignment_resolved":
      copy.auditPendingAssignmentResolved,
    "work_logs.record_pending_reassigned": copy.auditPendingReassigned,
    "work_logs.record_expired_pending": copy.auditExpiredPending,
    "work_logs.self_approval_undone": copy.auditSelfApprovalUndone,
    "work_logs.approval_undone": copy.auditApprovalUndone,
    "work_logs.rejection_correction_extended":
      copy.auditCorrectionDeadlineExtended,
    "work_logs.pending_owner_migrated": copy.auditPendingOwnerMigrated,
    "work_logs.pending_assignment_migrated":
      copy.auditPendingAssignmentMigrated,
    "work_logs.self_approval_migration_reverted":
      copy.auditSelfApprovalMigrationReverted,
    "work_logs.self_approval_migrated": copy.auditSelfApprovalMigrated,
    "work_logs.record_older_date_overridden": copy.auditOlderDateOverridden,
    "work_logs.approval_reversed_by_admin": copy.auditApprovalReversedByAdmin,
    "work_logs.expired_claim_restored": copy.auditExpiredClaimRestored,
  };
  return labels[eventType] ?? copy.auditUnknownAction;
}

export function auditStateLabel(
  state: string | number,
  copy: WorkInOfficeCopy,
) {
  const labels: Record<string, string> = {
    draft: copy.stateDraft,
    pending: copy.statePending,
    pending_assignment: copy.statePendingAssignment,
    approved: copy.stateApproved,
    rejected: copy.stateRejected,
    not_required: copy.stateNotRequired,
    expired_pending: copy.stateExpiredPending,
  };
  return labels[String(state)] ?? copy.auditStateUnknown;
}
