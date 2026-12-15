import { createInMemoryAllowanceStore } from "../../support/in-memory-allowance-store";
import { allowanceStoreContract } from "../../support/allowance-store.contract";

allowanceStoreContract("in-memory", async () => ({
  store: createInMemoryAllowanceStore(),
  userId: "u1",
  otherUserId: "u2",
  leaveTypeId: "t1",
  otherLeaveTypeId: "t2",
}));
