const NO_PATTERNS =
  "It has no patterns yet, so it doesn't read anything. Add a seed with its first pattern.";
const READS_TESTS =
  "It reads test cases by their titles, and a program's code isn't moved around in a test file.";
const READS_BUILDS =
  "It gives a type to what a test builds. What the program does with it is another pack's seed.";
const NO_RUST_PROGRAMS =
  "The programs here are written in TypeScript, Python and Ruby. Rust needs an entry in `language.ts` first.";

/** The packs that have no program here, each with the reason. A pack in neither list fails the tests. */
export const WITHOUT_SEED: Readonly<Record<string, string>> = {
  connect: NO_PATTERNS,
  "grpc-js": NO_PATTERNS,
  "grpc-ruby": NO_PATTERNS,
  grpcio: NO_PATTERNS,
  vitest: READS_TESTS,
  pytest: READS_TESTS,
  rspec: READS_TESTS,
  minitest: READS_TESTS,
  "factory-bot": READS_BUILDS,
  fabrication: READS_BUILDS,
  axum: NO_RUST_PROGRAMS,
};
