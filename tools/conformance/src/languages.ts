/**
 * The languages the suite reads every app in, and how each one's copy is
 * read. A copy is extracted with the packs `suss init` picks for it, so
 * the suite reads it the way a person setting the project up would.
 *
 * Rust is listed before its adapter exists. `pending.json` has an entry
 * for each app without a copy in Rust or Go. Their packs are the
 * ones the adapter design plans, and the PR that adds a copy corrects
 * the list to the packs it ships.
 */

export type Language = "typescript" | "python" | "ruby" | "rust" | "go";

export interface LanguageRunner {
  /** What `suss extract --lang` takes for this language. */
  readonly lang: string;
  /** The packs the copy is extracted with, as `-f` takes them. */
  readonly packs: readonly string[];
  /** Set when suss may find nothing at all in a copy, so that the case reports what's missing and the extract doesn't fail. */
  readonly allowEmpty?: true;
}

export const LANGUAGES: Record<Language, LanguageRunner> = {
  typescript: { lang: "typescript", packs: ["express", "fetch", "pg", "node"] },
  python: {
    lang: "python",
    packs: ["fastapi", "httpx", 'sqlalchemy={"storageSystem":"postgresql"}'],
  },
  ruby: { lang: "ruby", packs: ["rails", "faraday", "pg-ruby"] },
  rust: { lang: "rust", packs: ["axum", "reqwest", "sqlx"] },
  go: { lang: "go", packs: ["go-net-http", "go-http", "database-sql"] },
};

export const LANGUAGE_NAMES = Object.keys(LANGUAGES) as Language[];
