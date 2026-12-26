/**
 * Loads the adapter for a language when a command starts reading it.
 *
 * An adapter comes with a compiler or a parser, and loading one can take
 * longer than the rest of a run that gives back stored summaries. So the
 * rest of the CLI imports only types from the adapters. What a command
 * asks about a project before it reads any source is in each adapter's
 * `project-files` entry, which doesn't load the parser.
 */

import type { Language } from "./language.js";

export const LANGUAGE_ADAPTERS = {
  typescript: () => import("@suss/adapter-typescript"),
  python: () => import("@suss/adapter-python"),
  ruby: () => import("@suss/adapter-ruby"),
  go: () => import("@suss/adapter-go"),
  rust: () => import("@suss/adapter-rust"),
} satisfies Record<Language, () => Promise<unknown>>;
