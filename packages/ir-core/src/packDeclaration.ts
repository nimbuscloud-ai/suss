/**
 * What a pack declares about itself, for tools that list or suggest
 * packs without loading their patterns.
 *
 * `suss init` suggests a pack when a project's manifest lists the
 * library, and the packages page lists every pack with a line about
 * what it reads. Both read these declarations, so there is no separate
 * table to keep in step with the packs.
 */

import type { PackSide } from "./packSides.js";

/**
 * The manifest a dependency is declared in: `package.json` for npm,
 * `pyproject.toml` or a requirements file for pypi, the Gemfile for
 * rubygems, `Cargo.toml` for crates and `go.mod` for go. A Go dependency
 * is named by its module path, major version suffix included, such as
 * `github.com/jackc/pgx/v5`, because that is the name `go.mod` lists.
 */
export type Ecosystem = "npm" | "pypi" | "rubygems" | "crates" | "go";

/** A language a pack reads, spelled the way its adapter spells it. */
export type PackLanguage = "typescript" | "python" | "ruby" | "rust" | "go";

/**
 * A value a pack cannot work out from the code, which the project has
 * to write down before the pack reads anything: which directory the
 * classes are under, which file the routes are in.
 */
export interface PackConfiguration {
  /** Where to write it, relative to the project. */
  file: string;
  /** A starting point, with this project's own values to fill in. */
  example: Record<string, unknown>;
  /** Whether the pack refuses to run without it. */
  required: boolean;
  /** What the value is, in a sentence. */
  why: string;
  /**
   * What `suss init` writes to `file` when it sets a project up: the
   * values a project the library's own generator made has. Absent when no
   * value suits every project.
   */
  defaults?: Record<string, unknown>;
  /**
   * Reads the values from a file the project already has, so init can
   * write them when there are no defaults. Null when the project does
   * not say.
   */
  readFromProject?: (projectRoot: string) => ProjectValues | null;
  /**
   * The option that says which database is behind the connection, for a
   * pack whose library talks to several. When `readFromProject` does not
   * settle it, `suss init` works it out from the database drivers the
   * project depends on and the `DATABASE_URL` in its environment file.
   */
  databaseOption?: string;
  /**
   * The options whose value is a file or directory path, either one
   * string or a list of them. A relative one is read against the config
   * file, so a file kept outside the project points somewhere else. The
   * CLI reports each path where nothing exists, instead of letting the
   * pack look up classes in a directory that is not there.
   */
  paths?: readonly string[];
}

/** Values a project already states, and where, so init can say where each came from. */
export interface ProjectValues {
  values: Record<string, unknown>;
  /** Where the project says so, as a phrase such as "the adapter in config/database.yml". */
  from: string;
}

export interface PackDeclaration {
  /**
   * What the pack contributes. A `framework` pack discovers units, a
   * `client` pack binds a call to the route it reaches, and an
   * `effects` pack recognises calls inside units another pack found, so
   * on its own it comes back empty.
   */
  kind: "framework" | "client" | "effects";
  /** The npm package that ships the pack, which a project installs. */
  package: string;
  /**
   * What a project has to depend on for this pack to read anything.
   * Several entries mean any one of them, the way react-router ships
   * under two names.
   */
  dependencies: Array<{ ecosystem: Ecosystem; name: string }>;
  /**
   * Set for a library the language itself ships, which no manifest
   * lists: Ruby's Net::HTTP, the browser's fetch, Node's own surface.
   * Every project in that language is a candidate.
   */
  shippedWith?: PackLanguage;
  /**
   * Packs, by `-f` name, whose patterns this one has too, as `sqlmodel`
   * has the ones of `sqlalchemy`. A run given both leaves the listed one
   * out, since a call read by both would be recorded twice.
   */
  includes?: readonly string[];
  /**
   * Text in a source file that shows the project calls a library the
   * language ships. No manifest can say that a project uses fetch, so
   * `suss init` looks for a call before it sets up a project on the
   * strength of this pack alone.
   */
  sourcePattern?: RegExp;
  /**
   * Text that shows a file serves requests, for a framework whose server
   * files don't have to import it, or whose library a page in the browser
   * imports too. Left out, importing one of `dependencies` shows it.
   */
  servesWhen?: RegExp;
  /** The line the packages page shows, one sentence, what it reads. */
  reads: string;
  /** Set when the pack needs a value from the project to run at all. */
  configuration?: PackConfiguration;
  /** The sides of boundaries the pack reads. Left out, `packSides` takes the ones of its kind. */
  sides?: readonly PackSide[];
}
