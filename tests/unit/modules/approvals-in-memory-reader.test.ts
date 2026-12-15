import { createInMemoryApprovalWorld } from "../../support/approval-world";
import { approvalContextReaderContract } from "../../support/approval-context-reader.contract";

approvalContextReaderContract("in-memory", async (scenario) => createInMemoryApprovalWorld(scenario));
