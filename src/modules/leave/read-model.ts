import "server-only";
/**
 * Leave reads and guarded writes that approvals, balances, calendar and the admin services still call
 * directly. A leaf entry (it imports no leave use case, so it cannot create a cycle). A4 and A5 replace
 * these with ports that leave owns; until then this is the module's second public entry.
 */
export {
  countInbox,
  findRequestForReview,
  findRequestOfUser,
  hasApprovedRequest,
  type InboxScope,
  type LeaveRequestRow,
  listActiveRequestsInRange,
  listInbox,
  listPendingAssignedTo,
  listPendingRequestsInDepartment,
  listPendingRequestsOf,
  listPendingSelfRouted,
  listRecentDecisions,
  lockLeaveRequest,
  reassignIfCurrent,
  updateStatusIfCurrent,
} from "./infrastructure/drizzle-leave-request.repository";
