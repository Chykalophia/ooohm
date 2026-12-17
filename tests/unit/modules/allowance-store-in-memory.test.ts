import { createInMemoryAllowanceStore } from "../../support/in-memory-allowance-store";
import { allowanceStoreContract } from "../../support/allowance-store.contract";

allowanceStoreContract("in-memory", async () => {
  const store = createInMemoryAllowanceStore();
  store.addMember({ id: "u1", companyId: "c1", departmentId: "d-u1" });
  store.addMember({ id: "u2", companyId: "c1", departmentId: "d-u2" });
  store.addMember({ id: "u3", companyId: "c1", isActive: false });
  return {
    store,
    companyId: "c1",
    userId: "u1",
    otherUserId: "u2",
    inactiveUserId: "u3",
    leaveTypeId: "t1",
    otherLeaveTypeId: "t2",
    ruleFor: async (userId, leaveTypeId, days) => store.addRule({ companyId: "c1", leaveTypeId, departmentId: `d-${userId}`, levelId: null, days }),
    book: async (booking) => store.book(booking),
  };
});
