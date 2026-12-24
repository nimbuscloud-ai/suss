/**
 * Prints what suss is sure of and wrong about in random programs, with the
 * smallest program for each.
 *
 *   npx tsx src/values-across-calls/survey.ts python 1 100
 *
 * The numbers are the first seed and how many programs to try. A failure
 * is cut down until nothing can go, and programs that end up the same are
 * listed once. `cases` in place of the numbers runs the fixed programs.
 */

import { compare, isFailure, RUNS } from "./compare.js";
import { fixedPrograms } from "./fixed.js";
import { randomProgram } from "./generate.js";
import { LANGUAGES, type LanguageName } from "./languages.js";
import { described, failureReport } from "./report.js";
import { shrink } from "./shrink.js";

async function survey(
  name: LanguageName,
  first: number,
  count: number,
): Promise<void> {
  const language = LANGUAGES[name];
  const programs = Array.from({ length: count }, (_, i) =>
    randomProgram(first + i),
  );
  const { results, strange } = await compare(
    programs.map((one) => language.write(one)),
    RUNS,
    language,
  );
  for (const [i, said] of strange) {
    console.log(`seed ${first + i} is not a valid program: ${said}`);
  }

  const counts = new Map<string, number>();
  for (const { verdict } of results.flatMap((one) => one ?? [])) {
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  }
  const failed = programs
    .map((program, i) => ({ program, seed: first + i, result: results[i] }))
    .filter(({ result }) => result?.some(isFailure) ?? false);
  console.log(
    `${name}: ${count} programs, ${failed.length} fail. Requests:`,
    Object.fromEntries(counts),
  );

  const smallest = await shrink(
    failed.map(({ program }) => program),
    RUNS,
    language,
  );
  const seeds = new Map<string, number[]>();
  for (const [i, program] of smallest.entries()) {
    const text = JSON.stringify(program);
    seeds.set(text, [...(seeds.get(text) ?? []), failed[i]?.seed ?? 0]);
  }
  const causes = [...seeds].sort(([, a], [, b]) => b.length - a.length);
  const files = causes.map(([text]) => language.write(JSON.parse(text)));
  const again = await compare(files, RUNS, language);
  for (const [i, [, from]] of causes.entries()) {
    console.log(`\n${from.length} times, seeds ${from.slice(0, 8).join(" ")}`);
    console.log(failureReport(files[i] ?? {}, again.results[i] ?? []));
  }
}

async function fixedCases(name: LanguageName): Promise<void> {
  const programs = fixedPrograms(name);
  const { results, strange } = await compare(
    programs.map(({ files }) => files),
    RUNS,
    LANGUAGES[name],
  );
  for (const [i, { title, files }] of programs.entries()) {
    const result = results[i] ?? [];
    console.log(`\n${title} ${strange.get(i) ?? ""}`);
    console.log(
      result.some(isFailure)
        ? failureReport(files, result)
        : result.map(described).join("\n"),
    );
  }
}

const [name = "", first = "1", count = "100"] = process.argv.slice(2);
if (!(name in LANGUAGES)) {
  throw new Error(`the first argument is one of ${Object.keys(LANGUAGES)}`);
}

await (first === "cases"
  ? fixedCases(name as LanguageName)
  : survey(name as LanguageName, Number(first), Number(count)));
