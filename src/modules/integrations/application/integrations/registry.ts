import "server-only";
import { createAdapterRegistry } from "@/modules/integrations/application/integrations/adapter";
import { installedAdapters } from "@/modules/integrations/application/integrations/installed";

/** The registry the app and the worker use: whatever `installed.ts` lists. Empty in v1. */
export const adapterRegistry = createAdapterRegistry(installedAdapters);
