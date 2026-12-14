import "server-only";
/** Reads and guarded writes other modules call directly (a leaf entry: no use case, so no cycles). */
export * from "./infrastructure/drizzle-email-templates.repository";
