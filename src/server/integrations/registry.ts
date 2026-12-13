import "server-only";
import { createAdapterRegistry } from "./adapter";
import { installedAdapters } from "./installed";

/** The registry the app and the worker use: whatever `installed.ts` lists. Empty in v1. */
export const adapterRegistry = createAdapterRegistry(installedAdapters);
