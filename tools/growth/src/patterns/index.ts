import { GO_PATTERNS } from "./go.js";
import { PYTHON_PATTERNS } from "./python.js";
import { RUBY_PATTERNS } from "./ruby.js";
import { TYPESCRIPT_PATTERNS } from "./typescript.js";

import type { Pattern } from "../types.js";

export const PATTERNS: readonly Pattern[] = [
  ...TYPESCRIPT_PATTERNS,
  ...PYTHON_PATTERNS,
  ...RUBY_PATTERNS,
  ...GO_PATTERNS,
];
