import "global-jsdom/register";
import { cleanup } from "@testing-library/react";
import { afterEach } from "node:test";

// Node has its own FormData; React must build one from a jsdom form, so use jsdom's.
Object.assign(globalThis, { FormData: window.FormData });

// React reads this to know it runs under a test harness (no act() warnings).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => cleanup());
