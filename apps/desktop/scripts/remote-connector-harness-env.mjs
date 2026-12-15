import { mock } from "bun:test";

// The headless Android harness runs without an Electron app or a user profile.
mock.module("../src/main/logger.js", () => ({ getAppLogger: () => console }));
mock.module("../src/main/i18n/index.js", () => ({ mainT: (key) => key }));
