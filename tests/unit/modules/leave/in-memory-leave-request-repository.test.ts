import { createInMemoryLeaveRequestRepository } from "../../../support/in-memory-leave-request-repository";
import { leaveRequestRepositoryContract } from "../../../support/leave-request-repository.contract";

leaveRequestRepositoryContract("in-memory", async () => ({
  repo: createInMemoryLeaveRequestRepository(),
  companyId: "c1",
  otherCompanyId: "c2",
  userId: "u1",
  otherUserId: "u2",
  approverId: "m1",
  otherApproverId: "m2",
  leaveTypeId: "t1",
}));
