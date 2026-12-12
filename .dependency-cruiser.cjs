/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    {
      name: "domain-is-pure",
      comment: "The domain imports only itself; no framework, database or vendor packages.",
      severity: "error",
      from: { path: "^src/(domain|shared/kernel)/" },
      to: { pathNot: ["^src/(domain|shared/kernel)/", "^src/shared/lib/result\\.ts$"] },
    },
    {
      name: "module-domain-is-pure",
      comment: "A module domain may use only its own domain and the shared kernel.",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/domain/" },
      to: { pathNot: ["^src/modules/$1/domain/", "^src/shared/kernel/", "^src/shared/lib/result\\.ts$"] },
    },
    {
      name: "app-not-to-infrastructure",
      comment: "Pages, actions and routes call services, never repositories, the database or vendor SDKs.",
      severity: "error",
      from: { path: "^src/app/" },
      to: {
        path: ["^src/server/repositories/", "^src/modules/[^/]+/infrastructure/", "^src/db/", "node_modules/(drizzle-orm|postgres|@electric-sql|better-auth|nodemailer)/"],
        pathNot: "^src/db/types\\.ts$",
      },
    },
    {
      name: "components-not-to-server",
      severity: "error",
      from: { path: "^src/(components|shared/ui)/" },
      to: { path: ["^src/server/", "^src/db/", "^src/app/", "^src/modules/[^/]+/(application|infrastructure)/", "^src/lib/(env|auth)\\.ts$"] },
    },
    {
      name: "application-not-to-concrete-infrastructure",
      severity: "error",
      from: { path: "^src/(server/services|modules/[^/]+/application)/" },
      to: { path: ["^src/db/(index|connect)", "^src/lib/(env|auth|mail)", "node_modules/(nodemailer|better-auth|next|postgres|@electric-sql)/"] },
    },
    {
      name: "vendor-sdk-only-in-infrastructure",
      comment: "Vendor SDKs are imported only in infrastructure files. The two lib exceptions are the Better Auth policy adapter and its database-backed sign-in limiter.",
      severity: "error",
      from: {
        path: "^src/",
        pathNot: [
          "^src/db/",
          "^src/lib/(auth|auth-policy|auth-client|sign-in-throttle)\\.ts$",
          "^src/lib/mail/smtp\\.ts$",
          "^src/server/(repositories/|runtime\\.ts$|admin/|identity/)",
          "^src/modules/[^/]+/infrastructure/",
        ],
      },
      to: { path: "node_modules/(nodemailer|better-auth|@better-auth|postgres|@electric-sql|drizzle-orm)/" },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    includeOnly: "^(src|node_modules)",
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default", "types"] },
  },
};
