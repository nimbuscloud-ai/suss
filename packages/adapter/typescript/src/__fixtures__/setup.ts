/**
 * Runs before each test file.
 *
 * The test files of one worker share a project, and the adapter remembers
 * where that project's imports lead. Without this, `./run.js` in one file
 * could still lead to the `/run.ts` that another file wrote and removed.
 */

import { createStrictTestProject, createTestProject } from "@suss/test-project";

import { forgetAllImports } from "../bootstrap/lazyProjectInit.js";

forgetAllImports(createTestProject());
forgetAllImports(createStrictTestProject());
