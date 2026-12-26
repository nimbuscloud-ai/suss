/**
 * The command dispatch behind the `suss` executable, and the usage text.
 *
 * The executable passes its arguments here and sets the exit code this
 * returns. The dispatch never calls process.exit, so a test can call
 * runCli in process and still see its assertions fail.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { ask, preloadForQuestion, readsSummaries } from "./ask.js";
import {
  CACHE_DIR_ENV,
  COMMANDS_WITH_CACHE_DIR,
  restoreCacheDir,
  setCacheDir,
  takeCacheDirFlag,
} from "./cacheDirFlag.js";
import {
  CHANGED_FILES_NEED_SINCE,
  check,
  checkDir,
  checkEmptyProject,
} from "./check.js";
import { checkAt } from "./checkAt.js";
import { readBase, repositoryOf } from "./checkBase.js";
import { exitCodeOf } from "./checkOutcome.js";
import { commandHelp } from "./commandHelp.js";
import { parseConfidenceFlag } from "./confidenceFilter.js";
import { contract } from "./contract.js";
import { corroborate } from "./corroborateCommand.js";
import {
  extractToOutput,
  incompletenessPathFor,
  languageOfRun,
} from "./extract.js";
import { feedbackCommand } from "./feedback/feedbackCommand.js";
import { inspectFlow } from "./flow.js";
import { initInteractive } from "./initInteractive.js";
import { inspectDiff, inspectDir } from "./inspect.js";
import { inspectFiles, inspectFolderAt } from "./inspectAt.js";
import { intentCheckCommand } from "./intentCheckCommand.js";
import { intentDraft } from "./intentDraftCommand.js";
import { intentKeep } from "./intentKeep.js";
import { intentOutcomesCommand } from "./intentOutcomes.js";
import { writeSummaries } from "./jsonStream.js";
import { LANGUAGES, parseLanguage } from "./language.js";
import { runMap } from "./map/mapCommand.js";
import { nothingMatchedMessage } from "./nothingMatched.js";
import { prdDraft } from "./prdDraftCommand.js";
import { PROJECT_FILE, readEntryIndex } from "./projectFile.js";
import {
  clearEarlierReads,
  commandFor,
  declaredReads,
  extractEntryFor,
  extractLanguagesOf,
  packFlags,
  packSpecsOf,
  readProjectSaying,
  whereReadsCameFrom,
} from "./projectRead.js";
import {
  READ_LIMIT_FLAGS,
  READ_LIMIT_OPTIONS,
  readLimitChoices,
} from "./readLimits.js";
import { stubDraft } from "./stubDraftCommand.js";
import { readSummaries } from "./summaryFile.js";
import { unreadRecordIn } from "./summaryFolder.js";
import { writeUnreadNote } from "./unreadNotes.js";
import { installedVersion, printUpdateNoticeIfBehind } from "./updateNotice.js";
import { UsageError } from "./usageError.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { BaseRevision } from "./checkBase.js";
import type { ContractSource } from "./contract.js";
import type { ExtractOptions } from "./extract.js";
import type { Language } from "./language.js";
import type { ReadEntry } from "./projectRead.js";
import type { ReadLimitChoices } from "./readLimits.js";

export const USAGE = `
Usage:
  suss init [<directory>] [--plain | --json | --write [--overwrite]]
  suss extract [-p <tsconfig> | --dir <directory>] [--lang typescript|python|ruby|go|rust] [-f <pack>[=<config.json>] ...] [-o <output.json>] [--files <f1> <f2> ...] [--gaps strict|permissive|silent]
  suss extract --out-dir <directory> [--dir <project>]
  suss inspect [<summaries.json> | --dir <directory>]
  suss inspect [<summaries.json> | --dir <directory>] --at <route | file[:line] | function | boundary | summary-id>
  suss inspect --diff <before.json | directory> <after.json | directory>
  suss inspect --flow "<METHOD> <url>" [<summaries.json> | --dir <directory>] [--entry <name>] [--scope <document>] [--json]
  suss check [--dir <directory>] [--intent <intent-dir>] [--all] [--json] [-o <output>]
  suss check <provider.json> <consumer.json> [--all] [--json] [-o <output>]
  suss check [--dir <directory>] --at <file[:line] | boundary | summary-id> [--json]
  suss check [--dir <directory>] --since <earlier-directory> [--changed-files <file>] [--json]
  suss check [--dir <directory>] --base <git ref> [--json]
  suss ask "<question>" [--dir <directory> | <summaries.json>] [--project <directory>] [--all] [--json]
  suss map [<directory>] [--dir <summaries>] [-o <page.html>] [--json] [--confidence high|low] [--links editor|github]
  suss contract --from <source> <spec> [-o <output.json>]
  suss corroborate --experimental [-p <tsconfig> | --dir <directory>] [-f <pack> ...] [-o <output.json>]
  suss infer stub <package> [-p <tsconfig> | --dir <directory>] [-o <file | ->]
  suss infer intent --from <summaries.json | directory> [-o <directory> | --into <directory>]
  suss infer prd --from <intent-directory> [-o <directory> | --into <directory>]
  suss intent outcomes --from <intent-directory> [--json]
  suss intent check <change-list> --before <dir | file> --after <dir | file> [--prompts <file>] [--json]
  suss intent keep <change-list> --dir <dir | file> --audience <text> [--into <directory>]
  suss feedback [wrong-finding | missed-bug | support-request | crash | slow] [--library <name>] [--language <lang>] [--finding-kind <kind>] [--severity <level>] [--json]
  suss --version

Commands:
  init      Work out which packs this project needs and offer to set them up.
            Piped or in CI, it prints the commands instead of asking.
  extract   Read your source and describe what each boundary does.
            Without -f, it reads the packs from suss.json, or picks the
            ones init would when there is no file.
  inspect   Read a summaries file back in a form meant for people. Given
            nothing, it reads the current project first and prints
            what it found.
  check     Compare two sides of a boundary and report what disagrees.
            Without arguments, it reads the current project first. --at
            reports on one file, line, boundary, or summary instead of
            the whole folder.
  ask       Answer one question about one boundary from summaries on disk.
            Without one, it reads the current project first.
  map       Read the project, check it, and write one HTML page showing
            its routes, GraphQL fields, tables and env vars, opened from
            disk with no network. Start here on a new project.
  contract  Describe boundaries from a schema or deploy template
  corroborate  Extract, then run each handler against its own claims
            (experimental). A claim that survives execution is marked
            observed; one that fails carries a concrete counterexample.
  infer     Draft an artifact for you to curate. "infer stub" writes a
            dependency stub skeleton, the checked-in file that states
            what a package suss cannot read does, from the project's
            observed calls into it (TypeScript), imports of it
            (Python), or requires and superclasses spelled from it
            (Ruby), and it can't draft one for Go or Rust yet. "infer intent"
            writes one boundary intent doc per boundary in a summaries file, saying
            what the code does today, for you to turn into what the team
            meant. "infer prd" reads those once they are curated and
            writes a PRD per boundary, one scenario per outcome, for you
            to say why each is there.
  intent    Read the intent documents in a folder. "intent outcomes"
            lists every outcome a boundary document declares, as the
            <intent-name>.<outcome-id> a PRD scenario links to.
            "intent check" compares a change list, the changes an
            agent said it would make, with the summaries from before
            and after, and says which entries are done and which
            changes that weren't asked for. "intent keep" writes a change
            list's entries as boundary intent documents.
  feedback  Draft a problem report and print the link to its GitHub form.
            Posts nothing. Without a kind, it lists all five with a link
            each.

Options (init, extract, inspect, check, ask, map):
  --cache-dir      Where suss keeps its extraction cache, instead of .suss in
                   the project. SUSS_CACHE_DIR sets the same thing, and the
                   flag wins. Use it to read a checkout you may not write to.

Options (a bare check or map, and extract --out-dir, which run every read):
  --jobs           How many reads run at once. Up to 4 by default, fewer
                   on a machine without the cores or memory for that many
  --read-timeout   Minutes one read may run before it is stopped and the
                   rest carry on. 20 by default, and 0 turns it off
  --read-memory    The heap one read may grow to, in megabytes. By default
                   the size in NODE_OPTIONS, or an even share of the
                   machine's memory, at most 16384
  A bare extract runs every read too when suss.json lists several, and
  takes the same three.

Options (init):
  --plain          Print the commands instead of asking, even in a terminal
  --json           Print everything init found as JSON, including why each
                   pack was picked. It doesn't write anything, and it
                   can't be combined with --write
  --write          Print the commands, then write suss.json and each pack's
                   config file without asking, so an agent can finish
                   setting a project up. A suss.json that is already there
                   is left alone.
  --overwrite      With --write, replace a suss.json that is already there

Options (extract):
  -p, --project    Path to the tsconfig covering the code to read. Without it,
                   suss uses the nearest tsconfig, or reads the current
                   directory when there is none.
  --lang           Which language suss reads this project as: typescript,
                   python, ruby, go, or rust. Without it, suss works that
                   out from the files in the directory, and says so when it
                   cannot.
  -f, --framework  Which pack to use. Repeatable. Without it, suss reads
                   the packs from suss.json, or picks the ones init
                   would when there is no file. Built in are express,
                   fastapi, rails, react, fetch, axios, pg and many more.
                   Any other name is imported: as written when it has an
                   @ or a /, or else as @suss/packs/<name>, then
                   @suss/framework-<name>, then @suss/<name>. A name that
                   does not import prints every built-in pack.
                   Write -f <pack>=<config.json> to configure a pack, for
                   example to name the dispatcher your project sends
                   messages through. Each pack documents its own options.
  -o, --output     Write JSON to a file instead of stdout
  --out-dir        Run every read suss.json lists, contracts included, and
                   write each one's summaries to its own file in this
                   directory. Files an earlier --out-dir run wrote there
                   are replaced. Exits non-zero when any read failed, or
                   when an extract didn't write anything without --allow-empty.
  --files          Read only these source files
  --gaps           What to do with gaps: permissive (default) records them
                   in the summary, strict does the same and then fails the
                   run if it recorded any, silent skips gap detection
  --timing         Print how long each phase of the run took, to stderr
  --datalog-profile  Print what the rule evaluator spent its time on, rule
                   by rule. Use it when --timing shows the rules are slow.
  --no-cache       Read every file again instead of reusing the cache
  --explain        Show where the summaries came from, file by file and pack by
                   pack. Shown automatically when a run doesn't find anything.
  --allow-empty    A run that doesn't find anything exits non-zero by default;
                   this opts back into exiting 0
  --fail-on-pack-error  Exit non-zero when a pack throws while it reads,
                   was left out for want of an option, or has a path in
                   its config that doesn't point at anything
  --intent         A directory of intent documents. With a test pack such
                   as -f vitest, read only the test files its PRDs list
                   under coveredBy, instead of every test.

Options (inspect):
  --dir            Report how the summaries in a folder pair up, instead of
                   rendering one file. With --at, the folder to look in.
  --at             Print one thing instead of every summary: a route
                   ("POST /orders"), a file (src/dao.ts), a file and a line
                   (src/dao.ts:43), a function, a boundary
                   (dynamodb:editions) or a summary id. Spelled as in
                   check --at. Exits non-zero when it doesn't match anything.
                   Doesn't go with --diff or --flow.
  --diff           Compare two summary files, or two folders of them, and
                   report what moved
  --json           With --diff, write the diff as JSON for a machine
  --changed-files  With --diff, a file listing the paths a change touched,
                   one per line. Those files come last in the report and are
                   marked, since their own diff is in front of the reader
  --budget         With --diff, how many characters the report may come to.
                   Each block is written whole or left out, and the last
                   line counts what was left out
  --chain          With --diff, how many calls to print between a boundary
                   and something it reaches before the middle collapses
                   into a count. 3 by default; "full" prints every call,
                   0 doesn't print any
  --types          Spell out the types a summary names, rather than naming
                   them. A --diff run ignores it

Options (inspect --flow):
  --flow           The request to ask about, as a method and a URL:
                   "GET https://shop.example.com/api/orders/123". The answer
                   names the entry it came in by, every hop it took and what
                   admitted that hop, and the handler that serves it. A hop
                   waiting on something the declarations leave open is said to
                   be possible, never settled.
  --dir            Folder of summary files to read, instead of one file
  --entry          Which node the request comes in by, when there is more
                   than one way in
  --scope          Which document's node, when two documents declare the name
  --json           Write the chains as JSON instead of prose

Options (check):
  --dir            Folder of summary files. suss pairs them by boundary:
                   a route, a GraphQL field, a table, a queue, an env var
  --at             Report on one thing instead of the whole folder: a file
                   (src/dao.ts), a file and a line (src/dao.ts:43), a
                   boundary (dynamodb:editions#by-publication), or a summary
                   id (pkg::src/dao.ts::byPublication). Use it with --dir or
                   on a bare check, not with two files. Exits 1 when it
                   doesn't match anything.
  --intent         Folder of intent docs (*.intent / *.prd) to check the code
                   against. Use it with --dir or on a bare check, not with
                   two files.
  --since          Folder of summaries from an earlier run. The report
                   narrows to what changed since then: new findings,
                   findings that went away, and the boundaries the code
                   changed at. The run fails only on new findings.
  --changed-files  With --since, a file listing the paths a change touched,
                   one per line. The report keeps the new and resolved
                   findings with a side in one of those files, in a unit
                   whose behavior moved, or at a boundary that changed.
  --base           A git ref, such as origin/main. Reads the commit HEAD
                   branched from into a temporary folder, without touching
                   the checkout, and reports what --since and
                   --changed-files would for the files changed since it.
                   With --dir pointing at a project, reads that project
                   and finds the ref in its git repository.
  --all            Write out every finding, every pair and every unpaired
                   boundary. Without it a run prints errors and warnings in
                   full, and info findings too under --fail-on info. It
                   counts the rest. --at already prints in full, and --json
                   always has everything.
  --json           Write findings as JSON instead of prose
  -o, --output     Write findings to a file instead of stdout
  --fail-on        Which severity fails the run: error (default), warning,
                   info, none
  --confidence     high leaves out the low-confidence findings, from the
                   report and from --fail-on. low, the default, keeps
                   every finding, each low one with its reason
  --allow-empty    Exit 0 from a run that doesn't compare anything. Without
                   it that run exits 3. Two files aren't compared when
                   either one has no summaries
  --fail-on-unpaired  Exit non-zero when more boundaries went unpaired
                   than this: a count ("25") or a share ("50%")
  --fail-on-unreadable  Exit non-zero when a file in --dir could not be
                   read as summaries, instead of skipping it
  --sussignore     Path to a .sussignore file, instead of finding one nearby
  --no-suppressions  Report every finding, ignoring any .sussignore

Options (ask):
  It takes eleven questions, in these words:
    what can I project from <boundary>   what the boundary declares; also
                                         "what does <boundary> declare"
    what reads <boundary>                which units read it
    what writes <boundary>               which units write it
    what invokes <boundary>              which units invoke it
    what calls <unit or boundary>        which units call it
    what does <unit> reach               which boundaries a file or
                                         summary goes through
    what reaches <target>                which boundaries end up going
                                         through the target, however
                                         many calls away
    what does <package or unit> provide  every boundary it provides; also
                                         "what does <package> export"
    how is <unit or boundary> used       every call into it, grouped by
                                         what each passes, and the callers
                                         with what reaches them
    why does <unit> reach <boundary>     the call chain that gets there,
                                         with each hop's resolution
    why does <name> at <file>:<line> resolve to <target>
                                         the chain from a written name
                                         to the function it comes to
  Five of them also have a symbol form, which suss ask without a question
  lists. A boundary is written the way reports write it, and a shorter
  spelling matches more: "dynamodb:editions" covers every index on that
  table. A route written out in full, such as "POST /orders", matches only
  that route.
  --dir            Folder of summary files to read, instead of one file.
                   Given neither, ask reads the project first, the way
                   a bare check does
  --project        Where the source is, for a why question, and the
                   project to read when it isn't given summaries (default:
                   cwd)
  --all            List every unit an answer picked out. Without it a
                   long answer stops after ten and says how many are
                   left. --json is unaffected and always lists all.
  --json           Write the answer as JSON instead of prose
  -o, --output     Write the answer to a file instead of stdout

Options (map):
  --dir            Map summaries already written to this folder, instead
                   of reading the project
  -o, --out        Where to write the page. Default: .suss/map.html, or
                   under --cache-dir when that is given
  --json           Write the map as JSON instead of a page, to map.json
                   beside where the page would go unless -o says where
  --links          What each line links to: editor (default), the file on
                   disk, or github, the file at the commit that was read,
                   which leaves this machine's folders out of the page
  --confidence     high leaves the low-confidence findings off the page and
                   out of its counts. low, the default, keeps every finding
  The summaries it reads stay in a summaries folder next to the default
  page, so the suss ask commands the page shows run as written. It exits
  0 even when it didn't pair anything, and 1 when it didn't find a pack
  for the project or a flag was wrong.

Options (contract):
  --from           What kind of file to read: openapi, cloudformation,
                   terraform, serverless, storybook, appsync, prisma,
                   graphql, graphql-documents, wrangler. The spec after
                   it is a local path or an http(s) URL. A terraform
                   path may be one .tf file or the directory a module
                   lives in, and serverless, wrangler, prisma, storybook
                   and graphql-documents take a directory too
  --code-scope     Where a deployable unit's code is, written
                   <instance>=<dir>. Repeatable. Terraform only: a
                   configuration never says which directory a
                   container's image was built from, so check has
                   nothing to pair the unit's code against until you
                   say where it is
  --allow-empty    When suss doesn't read a boundary from the file, the
                   command exits non-zero by default; this opts back into
                   exiting 0
  -o, --output     Write JSON to a file instead of stdout

Options (corroborate):
  --experimental   Required. The command is early: today it runs REST
                   handlers from the express and fastify packs and only
                   checks claims with a literal status code.
  -p, --project    Path to the tsconfig covering the code to read
  --dir            Directory to read when there is no tsconfig
  -f, --framework  Which pack to use. Repeatable, same names as extract.
                   Without it, the packs from suss.json, as for extract.
  --runs           Verdict runs to aim for per claim (default 25)
  --attempts       Sampling attempts per claim before giving up (default 300)
  -o, --output     Write the annotated summaries to a file

Options (infer stub):
  -p, --project    Path to the tsconfig covering the code to read
  --dir            Directory to read when there is no tsconfig, or
                   when the code is Python or Ruby
  -o, --output     Where to write the draft. "-" prints it instead.
                   Default: suss/stubs/<package>.yaml next to the code.
                   A Python package can draft one file per imported
                   module; -o then has to be left off.

Options (infer intent):
  --from           The summaries file to read, from suss extract, or a
                   folder of them. Pick the boundaries there, with
                   extract's own --files and -f; infer writes a doc for
                   every boundary it is given.
  -o, --out        Folder the docs go in. Default: intent/. Docs already
                   there are written over, with a warning first.
  --into           The same folder, for a re-inference you want kept apart
                   from what you have curated: it refuses to write where
                   intent docs already are.

Options (infer prd):
  --from           The folder of curated boundary intent to read. A draft
                   still in it stops the run, since a PRD links to its
                   outcome ids.
  -o, --out        Folder the PRDs go in. Default: the --from folder.
  --into           The same folder, for a re-draft you want kept apart: it
                   refuses to write where PRDs already are.

Options (intent outcomes):
  --from           The folder of intent docs to read. A PRD in it is
                   skipped, since a PRD links to outcomes rather than
                   declaring any.
  --json           Write the outcomes as JSON instead of prose. An
                   outcome an inferred draft declares is left out, and
                   a line on stderr says how many.

Options (intent check):
  --before         The summaries from before the change: a folder, whose
                   files pair with --after's by name, or one file.
  --after          The summaries from after it.
  --prompts        The developer's messages, to check each entry's quote
                   against. A .jsonl file has one JSON object per line
                   with the message under prompt; any other file is one
                   message.
  --json           Write the verdicts as JSON.

Options (intent keep):
  --dir            The summaries of the code as it is now, a folder or
                   one file. Each transition's when comes from there.
  --audience       Who calls these boundaries. Required.
  --into           Folder the docs go in. Default: intent/. A doc that
                   is already there is left alone.

Options (feedback):
  --library        Library, framework or pack the report is about. Enters
                   the link only when suss already knows the name
  --language       Language the code is in: typescript, python, ruby, go or rust
  --finding-kind   Finding kind the report is about, for a wrong finding
  --severity       Severity of the finding: error, warning or info
  --json           Write the draft and links as JSON instead of prose

Exit codes:
  check exits 1 when a finding reaches --fail-on (error by default), or
  when --fail-on-unpaired or --fail-on-unreadable fires. It exits 3 when
  it doesn't compare anything, unless --allow-empty is given, and 4 when
  a bare check finds source it can't find a pack for.
  corroborate exits non-zero when a claim is refuted by execution.
  extract and contract exit non-zero when they don't read anything,
  unless --allow-empty is given.
  map exits non-zero when it doesn't find a pack for the project.
  infer stub exits non-zero when the project doesn't show any evidence of
  the package: no calls, no imports, no requires, no superclass.
  infer intent exits non-zero when suss couldn't draft any boundary.
  infer prd exits non-zero when it doesn't write a PRD.
  intent outcomes exits non-zero when the folder doesn't declare an
  outcome a PRD can link to yet.
  intent check exits non-zero when an entry is not done, or when a
  change that wasn't asked for has no explained line.
  intent keep exits non-zero when it doesn't write a document.

An interactive run ends with one line on stderr when a newer suss is on
the registry. Piped output and CI never see it, and setting
SUSS_NO_UPDATE_NOTICE turns it off everywhere.
`.trim();

/**
 * Runs one `suss` command line and resolves to its exit code. It never
 * calls process.exit, so a test can call it in process.
 */
export async function runCli(args: string[]): Promise<number> {
  // A test runs several command lines in one process, and a --cache-dir
  // from one must not carry into the next.
  const cacheDirBefore = process.env[CACHE_DIR_ENV];
  try {
    const code = await dispatch(args);
    await printUpdateNoticeIfBehind();
    return code;
  } catch (err) {
    const sentence = asSentence(err);
    if (sentence === null) {
      throw err;
    }

    // A caller that passed --json is parsing stdout, so the reason goes
    // there as JSON too. The sentence still goes to stderr for a person.
    if (args.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ error: sentence })}\n`);
    }

    process.stderr.write(`${sentence}\n`);
    return 1;
  } finally {
    restoreCacheDir(cacheDirBefore);
  }
}

/**
 * The message to print for an error the user caused, or null when the
 * error is a bug in suss. Errors from node's argument parser count as the
 * user's, because their message already says which flag was wrong.
 */
function asSentence(err: unknown): string | null {
  if (err instanceof UsageError) {
    return err.message;
  }

  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_")) {
    return `${(err as Error).message}\nRun \`suss --help\` for the flags.`;
  }

  return null;
}

async function dispatch(args: string[]): Promise<number> {
  // Handle --help here for every command. A command with strict flag
  // parsing would reject it, and `init` would take it for a directory.
  const flags = args.slice(0, endOfFlags(args));
  if (args.length === 0 || flags.some((a) => a === "--help" || a === "-h")) {
    const own = args[0] === undefined ? null : commandHelp(USAGE, args[0]);
    process.stdout.write(`${own ?? USAGE}\n`);
    return 0;
  }

  if (flags.some((a) => a === "--version" || a === "-v")) {
    process.stdout.write(`${installedVersion() ?? "unknown"}\n`);
    return 0;
  }

  const command = args[0];
  let rest = args.slice(1);
  if (command !== undefined && COMMANDS_WITH_CACHE_DIR.has(command)) {
    const taken = takeCacheDirFlag(rest);
    rest = taken.args;
    if (taken.cacheDir !== undefined) {
      setCacheDir(taken.cacheDir);
    }
  }

  if (command === "init") {
    return await runInit(rest);
  }
  if (command === "extract") {
    return await runExtract(rest);
  }
  if (command === "inspect") {
    return await runInspect(rest);
  }
  if (command === "check") {
    return await runCheck(rest);
  }
  if (command === "ask") {
    return await runAsk(rest);
  }
  if (command === "contract") {
    return await runContract(rest);
  }
  if (command === "corroborate") {
    return await runCorroborate(rest);
  }
  if (command === "infer") {
    return await runInfer(rest);
  }
  if (command === "intent") {
    return runIntent(rest);
  }
  if (command === "map") {
    return await runMap(rest);
  }
  if (command === "feedback") {
    return await feedbackCommand(rest);
  }
  process.stderr.write(
    `There is no "${command}" command. suss has init, extract, inspect, check, ask, map, contract, corroborate, infer, intent, and feedback.\n`,
  );
  process.stderr.write(`${USAGE}\n`);
  return 1;
}

/** Where `--` ends the flags, or the end of the arguments. */
function endOfFlags(args: string[]): number {
  const separator = args.indexOf("--");
  return separator === -1 ? args.length : separator;
}

/**
 * A run that pairs nothing fails by default, so `--fail-on-empty` has
 * nothing left to do. Refuse it with a message saying so, because a flag
 * that is silently ignored looks like it worked.
 */
function refuseFailOnEmpty(): never {
  throw new UsageError(
    "--fail-on-empty is gone. A run that doesn't find anything now fails by default; pass --allow-empty to opt back into exiting 0.",
  );
}

async function runInit(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      plain: { type: "boolean" },
      json: { type: "boolean" },
      write: { type: "boolean" },
      overwrite: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.overwrite === true && values.write !== true) {
    throw new UsageError(
      `--overwrite replaces a ${PROJECT_FILE} that --write would leave alone, so it needs --write. Try: suss init --write --overwrite`,
    );
  }
  if (values.json === true && values.write === true) {
    throw new UsageError(
      "--json prints what init found and doesn't write anything, so it does not go with --write. Run them one after the other.",
    );
  }

  const dir = positionals[0];
  return await initInteractive({
    ...(dir !== undefined ? { dir } : {}),
    ...(values.plain === true ? { plain: true } : {}),
    ...(values.json === true ? { json: true } : {}),
    ...(values.write === true ? { write: true } : {}),
    ...(values.overwrite === true ? { overwrite: true } : {}),
  });
}

/** What one read goes by. Without a `dir` it reads the folder the command was given. */
interface PickedRead {
  frameworks: string[];
  language?: Language | undefined;
  tsconfig?: string | undefined;
  dir?: string | undefined;
}

/**
 * The language of every read `suss.json` lists, or null when they have
 * several. When a read's folder is outside the root, the root's own files
 * can't say it.
 */
function languageOfEvery(reads: readonly ReadEntry[]): Language | null {
  const [language, ...others] = new Set(extractLanguagesOf(reads));
  return language === undefined || others.length > 0
    ? null
    : parseLanguage(language);
}

/**
 * The packs to use when the command line gave none, with the folder and
 * the tsconfig they read: the project's entry for the language in
 * `suss.json`, or else what `init` would pick. A `-p` the user typed
 * replaces both paths, and files the user typed replace the folder.
 * Returns null after printing why no packs apply.
 */
async function packsFromProject(source: {
  command: "extract" | "corroborate";
  root: string;
  tsconfig?: string;
  lang?: Language;
  filesNamed?: boolean;
}): Promise<PickedRead | null> {
  const { reads, declared, foldersFound } = await declaredReads(source.root);
  const sourceTyped =
    source.tsconfig !== undefined || source.filesNamed === true;
  const lang =
    source.lang ?? (declared && !sourceTyped ? languageOfEvery(reads) : null);
  const language = languageOfRun({
    frameworks: [],
    dir: source.root,
    ...(source.tsconfig !== undefined ? { tsconfig: source.tsconfig } : {}),
    ...(lang !== null ? { lang } : {}),
  });
  const entry = extractEntryFor(reads, language);
  if (entry === undefined) {
    process.stderr.write(noPacksMessage(source, language, reads, declared));
    return null;
  }

  const { dir: entryDir, project, ...withoutPaths } = entry;
  // With several reads in the language, one's folder would leave out the others'.
  const readsItsFolder =
    !sourceTyped &&
    extractLanguagesOf(reads).filter((one) => one === language).length === 1;
  const dir = readsItsFolder ? entryDir : undefined;
  const tsconfig =
    source.tsconfig ??
    (project === undefined ? undefined : path.resolve(source.root, project));
  const running = {
    ...withoutPaths,
    ...(dir === undefined ? {} : { dir }),
    ...(tsconfig === undefined
      ? {}
      : { project: path.relative(source.root, tsconfig) || "." }),
  };
  process.stderr.write(
    `${whereReadsCameFrom(source.root, declared, foldersFound)}\n  ${commandFor(running)}\n`,
  );
  return {
    frameworks: packSpecsOf(entry, source.root),
    language,
    tsconfig,
    dir: dir === undefined ? undefined : path.resolve(source.root, dir),
  };
}

function noPacksMessage(
  source: { command: "extract" | "corroborate"; root: string },
  language: Language,
  reads: readonly ReadEntry[],
  declared: boolean,
): string {
  const others = extractLanguagesOf(reads).filter((one) => one !== language);
  if (others.length > 0) {
    const listed = others
      .map(
        (one) =>
          `${one} (${packFlags(extractEntryFor(reads, one)?.packs ?? [])})`,
      )
      .join(", ");
    const where = declared ? PROJECT_FILE : "What \`suss init\` finds here";
    return `${where} has no ${language} packs, only ${listed}. Pass --lang for one of those, or -f to pick packs yourself.\n`;
  }
  if (declared) {
    return `${PROJECT_FILE} has no packs to read code with. Pass -f, or run \`suss init\` again.\n`;
  }
  const flags = source.command === "corroborate" ? "--experimental " : "";
  return `${source.command} needs at least one pack, so it knows what to look for, and suss didn't find anything in ${source.root} that matches one. Try: suss ${source.command} ${flags}${EXAMPLE_PACK_FLAGS[language]}\nRun \`suss --help\` for the built-in packs.\n`;
}

const EXAMPLE_PACK_FLAGS: Record<Language, string> = {
  typescript: "-p tsconfig.json -f express",
  python: "-f fastapi",
  ruby: "-f rails",
  go: "-f go-net-http",
  rust: "-f axum",
};

/**
 * For a command given no summaries to read: extract the project into a
 * temporary directory, print the commands that ran, and pass the
 * directory to the command, with the project it was read from.
 */
async function withProjectRead(
  run: (dir: string, projectRoot: string) => number,
  root = process.cwd(),
  nothingMatched: (root: string) => number = sayNothingMatched,
  limits: ReadLimitChoices = readLimitChoices({}),
): Promise<number> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "suss-read-"));
  try {
    const report = await readProjectSaying(root, dir, true, limits);
    if (report === null) {
      return nothingMatched(root);
    }

    if (report.ran.length === 0) {
      return 1;
    }
    process.stderr.write("\n");
    return run(dir, root);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sayNothingMatched(root: string): number {
  process.stderr.write(
    `${nothingMatchedMessage(
      root,
      "There is nothing to read.",
      "Run `suss init` to see what suss looked for, or pass a summaries file.",
    )}\n`,
  );
  return 1;
}

/**
 * `suss extract --out-dir`: every read the project declares, each into
 * its own file in the directory, the same files a bare `suss check`
 * reads from a temporary one. Files an earlier run wrote there are
 * replaced. Exits non-zero when any read failed, since a directory with
 * one entry missing describes only part of the project. An extract that
 * didn't write a summary fails it too, as it fails a single `extract`.
 */
async function extractProjectInto(
  outDir: string,
  root: string | undefined,
  allowEmpty: boolean,
  limits: ReadLimitChoices,
  quiet = false,
): Promise<number> {
  const resolved = path.resolve(outDir);
  clearEarlierReads(resolved);
  const projectRoot = path.resolve(root ?? process.cwd());
  const report = await readProjectSaying(projectRoot, resolved, quiet, limits);
  if (report === null) {
    return sayNothingMatched(projectRoot);
  }

  if (!allowEmpty && report.empty.length > 0) {
    for (const command of report.empty) {
      process.stderr.write(
        `Failing because \`${command}\` didn't produce any summaries. Pass --allow-empty when that is expected.\n`,
      );
    }
    return 1;
  }
  return report.failed.length > 0 ? 1 : 0;
}

/**
 * A bare `suss extract` in a project whose `suss.json` lists several
 * reads: run them all and write one array holding every entry's
 * summaries, to stdout or to `-o`. `--out-dir` is the way to keep them
 * in separate files. A read that fails is named on stderr and the rest
 * still run, but the exit code is 1.
 */
async function extractProjectMerged(
  root: string,
  output: string | undefined,
  allowEmpty: boolean,
  limits: ReadLimitChoices,
): Promise<number> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "suss-read-"));
  try {
    const code = await extractProjectInto(dir, root, allowEmpty, limits, true);
    const files = readdirSync(dir)
      .filter((name) => readEntryIndex(name) !== null)
      .sort((a, b) => (readEntryIndex(a) ?? 0) - (readEntryIndex(b) ?? 0));
    const summaries: BehavioralSummary[] = files.flatMap((name) =>
      readSummaries(path.join(dir, name)),
    );
    const outPath = output === undefined ? undefined : path.resolve(output);
    await writeSummaries(summaries, outPath);
    if (outPath !== undefined) {
      writeUnreadNote(
        incompletenessPathFor(outPath),
        null,
        unreadRecordIn(dir),
      );
      process.stderr.write(
        `Wrote ${summaries.length} summar${summaries.length === 1 ? "y" : "ies"} to ${outPath}\n`,
      );
    }
    return code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** True when the command line picks one read, so `suss.json` is not asked for the rest. */
function namesOneRead(
  values: Record<string, unknown>,
  positionals: readonly string[],
): boolean {
  return (
    positionals.length > 0 ||
    ["framework", "lang", "project", "files", "intent"].some(
      (flag) => values[flag] !== undefined,
    )
  );
}

/** The flags that change one run, which an extract of every read does not pass to its entries. */
function flagsEntriesIgnore(values: Record<string, unknown>): string[] {
  return OUT_DIR_REFUSES.filter((flag) => values[flag] !== undefined);
}

/** The extract flags that change one run, which `--out-dir` does not pass to its entries. */
const OUT_DIR_REFUSES = [
  "gaps",
  "timing",
  "datalog-profile",
  "no-cache",
  "explain",
  "fail-on-pack-error",
] as const;

async function runExtract(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      project: { type: "string", short: "p" },
      dir: { type: "string" },
      lang: { type: "string" },
      framework: { type: "string", short: "f", multiple: true },
      output: { type: "string", short: "o" },
      gaps: { type: "string" },
      files: { type: "string", multiple: true },
      timing: { type: "boolean" },
      "datalog-profile": { type: "boolean" },
      "no-cache": { type: "boolean" },
      explain: { type: "boolean" },
      "allow-empty": { type: "boolean" },
      "fail-on-empty": { type: "boolean" },
      "fail-on-pack-error": { type: "boolean" },
      "out-dir": { type: "string" },
      intent: { type: "string" },
      ...READ_LIMIT_OPTIONS,
    },
    allowPositionals: true,
  });

  if (values["fail-on-empty"] === true) {
    refuseFailOnEmpty();
  }

  const root = path.resolve(values.dir ?? process.cwd());
  const everyRead =
    values["out-dir"] !== undefined ||
    (!namesOneRead(values, positionals) &&
      (await declaredReads(root)).reads.length > 1);
  const limitFlags = READ_LIMIT_FLAGS.filter(
    (flag) => values[flag] !== undefined,
  );
  if (!everyRead && limitFlags.length > 0) {
    process.stderr.write(
      `${limitFlags.map((flag) => `--${flag}`).join(", ")} set how the reads ${PROJECT_FILE} lists run, and this extract runs one read in this process. Drop ${limitFlags.length === 1 ? "it" : "them"}, or use --out-dir to run every read.\n`,
    );
    return 1;
  }

  if (values["out-dir"] !== undefined) {
    const oneRead = [
      values.framework,
      values.output,
      values.project,
      values.lang,
      values.files,
      values.intent,
    ].some((value) => value !== undefined);
    if (oneRead || positionals.length > 0) {
      process.stderr.write(
        "--out-dir runs every read suss.json lists, so it doesn't take -f, -o, -p, --lang, --intent or files. Drop them, or drop --out-dir to extract with one set of packs.\n",
      );
      return 1;
    }

    const perRun = flagsEntriesIgnore(values);
    if (perRun.length > 0) {
      process.stderr.write(
        `--out-dir runs each entry of suss.json with its default settings, so ${perRun.map((flag) => `--${flag}`).join(", ")} would go unused. Drop ${perRun.length === 1 ? "it" : "them"}, or run one entry with plain \`suss extract\` to use ${perRun.length === 1 ? "it" : "them"}.\n`,
      );
      return 1;
    }

    return await extractProjectInto(
      values["out-dir"],
      values.dir,
      values["allow-empty"] === true,
      readLimitChoices(values),
    );
  }

  if (everyRead) {
    const perRun = flagsEntriesIgnore(values);
    if (perRun.length > 0) {
      process.stderr.write(
        `This project has several reads, and a bare extract runs each with its default settings, so ${perRun.map((flag) => `--${flag}`).join(", ")} would go unused. Drop ${perRun.length === 1 ? "it" : "them"}, or run one read with --lang and -f to use ${perRun.length === 1 ? "it" : "them"}.\n`,
      );
      return 1;
    }

    return await extractProjectMerged(
      root,
      values.output,
      values["allow-empty"] === true,
      readLimitChoices(values),
    );
  }

  const lang =
    values.lang === undefined ? undefined : parseLanguage(values.lang);
  if (values.lang !== undefined && lang === null) {
    process.stderr.write(
      `--lang takes ${LANGUAGES.join(", ")}. It got "${values.lang}".\n`,
    );
    return 1;
  }

  const given = values.framework ?? [];
  const picked: PickedRead | null =
    given.length > 0
      ? { frameworks: given, tsconfig: values.project }
      : await packsFromProject({
          command: "extract",
          root: path.resolve(values.dir ?? process.cwd()),
          filesNamed: values.files !== undefined || positionals.length > 0,
          ...(values.project !== undefined ? { tsconfig: values.project } : {}),
          ...(lang !== undefined && lang !== null ? { lang } : {}),
        });
  if (picked === null) {
    return 1;
  }
  const { frameworks, tsconfig, dir = values.dir, language = lang } = picked;

  const gaps = values.gaps as "strict" | "permissive" | "silent" | undefined;
  if (
    gaps !== undefined &&
    gaps !== "strict" &&
    gaps !== "permissive" &&
    gaps !== "silent"
  ) {
    process.stderr.write(
      `--gaps takes "strict", "permissive", or "silent". It got "${gaps}".\n`,
    );
    return 1;
  }

  if (tsconfig !== undefined && !existsSync(path.resolve(tsconfig))) {
    process.stderr.write(
      `No tsconfig at ${path.resolve(tsconfig)}. Leave -p off to read the current directory instead.\n`,
    );
    return 1;
  }

  if (dir !== undefined && !existsSync(path.resolve(dir))) {
    process.stderr.write(`No directory at ${path.resolve(dir)}.\n`);
    return 1;
  }

  // parseArgs takes one value per --files, so `--files a b` leaves "b"
  // as a positional. The user meant both as files.
  const files =
    values.files !== undefined && values.files.length > 0
      ? [...values.files, ...positionals]
      : positionals.length > 0
        ? positionals
        : undefined;

  const options: ExtractOptions = {
    ...(tsconfig !== undefined ? { tsconfig } : {}),
    ...(dir !== undefined ? { dir } : {}),
    ...(tsconfig !== values.project || dir !== values.dir
      ? { askedBy: root }
      : {}),
    ...(language !== undefined && language !== null ? { lang: language } : {}),
    frameworks,
    ...(files !== undefined ? { files } : {}),
    ...(values.output !== undefined ? { output: values.output } : {}),
    ...(gaps !== undefined ? { gaps } : {}),
    ...(values.timing === true ? { timing: true } : {}),
    ...(values["datalog-profile"] === true ? { datalogProfile: true } : {}),
    ...(values["no-cache"] === true ? { noCache: true } : {}),
    ...(values.explain === true ? { explain: true } : {}),
    ...(values["allow-empty"] === true ? { allowEmpty: true } : {}),
    ...(values["fail-on-pack-error"] === true ? { failOnPackError: true } : {}),
    ...(values.intent !== undefined ? { intent: values.intent } : {}),
  };

  // The run reports failure through process.exitCode. Clear it first so a
  // failure left by an earlier run in this process is not read as ours.
  process.exitCode = undefined;
  await extractToOutput(options);

  return process.exitCode === 1 ? 1 : 0;
}

/**
 * How many hops of a call chain a diff prints: a count, `"full"` for the
 * whole chain, undefined when the flag was left off, or `"bad"` when the
 * value is neither.
 */
function chainHops(
  text: string | undefined,
): number | "full" | undefined | "bad" {
  if (text === undefined) {
    return undefined;
  }
  if (text === "full") {
    return "full";
  }
  const hops = Number(text);
  return Number.isInteger(hops) && hops >= 0 ? hops : "bad";
}

/** Reads the list of files a change touched, one path per line, as `git diff --name-only` prints it. */
function readChangedFiles(file: string): string[] {
  if (!existsSync(file)) {
    throw new UsageError(
      `No file at ${file}. --changed-files reads one path per line, the format \`git diff --name-only\` writes.`,
    );
  }
  return readFileSync(file, "utf-8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * What plain `inspect` says to `--json`. It is the flag people try most,
 * so the message says where JSON output is.
 */
const INSPECT_JSON_MESSAGE =
  "inspect does not take --json. It prints for people. The summaries file it reads is already JSON, suss ask --json gives an answer in JSON, and suss inspect --diff and --flow both take --json.\n";

/** The flags `inspect --diff` reads, as the argument parser returns them. */
interface InspectDiffFlags {
  json?: boolean;
  budget?: string;
  chain?: string;
  "changed-files"?: string;
}

async function runInspect(argv: string[]): Promise<number> {
  if (argv.includes("--flow")) {
    if (argv.includes("--at")) {
      throw new UsageError(INSPECT_AT_ALONE_MESSAGE);
    }
    return await runFlow(argv);
  }

  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      at: { type: "string" },
      dir: { type: "string" },
      diff: { type: "boolean" },
      json: { type: "boolean" },
      types: { type: "boolean" },
      "changed-files": { type: "string" },
      budget: { type: "string" },
      chain: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.diff === true) {
    if (values.at !== undefined) {
      throw new UsageError(INSPECT_AT_ALONE_MESSAGE);
    }
    return runInspectDiff(positionals, values);
  }

  if (
    values["changed-files"] !== undefined ||
    values.budget !== undefined ||
    values.chain !== undefined
  ) {
    process.stderr.write(
      "--changed-files, --budget and --chain belong to inspect --diff. They set which files a pull request touched, how long the report may be, and how much of a call chain it prints.\n",
    );
    return 1;
  }
  // Only `--diff` takes --json. Refuse it here once, so no branch can
  // quietly ignore it.
  if (values.json === true) {
    process.stderr.write(INSPECT_JSON_MESSAGE);
    return 1;
  }

  const types = values.types === true ? { types: true } : {};
  const at = values.at === undefined ? {} : { at: values.at };
  if (values.dir !== undefined) {
    if (values.at !== undefined) {
      return inspectFolderAt({ dir: values.dir, at: values.at, ...types });
    }
    inspectDir({ dir: values.dir, ...types });
    return 0;
  }
  const file = positionals[0];
  if (file === undefined) {
    // With no file given, extract the current project and render each
    // summaries file as if the user had passed it.
    return await withProjectRead((dir) => {
      const files = readdirSync(dir)
        .sort()
        .filter((name) => readEntryIndex(name) !== null)
        .map((name) => path.join(dir, name));
      return inspectFiles({ files, ...at, ...types });
    });
  }
  return inspectFiles({ files: [file], ...at, ...types });
}

const INSPECT_AT_ALONE_MESSAGE =
  "--at prints the part of one run that a target points at. --diff compares two runs and --flow follows one request, so neither goes with --at. Use --at alone, or with a summaries file or --dir.";

function runInspectDiff(
  positionals: string[],
  values: InspectDiffFlags,
): number {
  const [before, after] = positionals;
  if (before === undefined || after === undefined) {
    throw new UsageError(
      "--diff compares two summary files, or two folders of them. Try: suss inspect --diff before.json after.json",
    );
  }

  const budgetText = values.budget;
  const budget = budgetText === undefined ? undefined : Number(budgetText);
  if (budget !== undefined && (!Number.isInteger(budget) || budget <= 0)) {
    throw new UsageError(
      `--budget takes a number of characters, such as --budget 60000. It got ${budgetText}.`,
    );
  }

  const changedFilesAt = values["changed-files"];
  const changedFiles =
    changedFilesAt === undefined ? undefined : readChangedFiles(changedFilesAt);

  const chain = chainHops(values.chain);
  if (chain === "bad") {
    throw new UsageError(
      `--chain takes a number of calls or "full", such as --chain 2. It got ${values.chain}.`,
    );
  }

  inspectDiff({
    before,
    after,
    ...(values.json === true ? { json: true } : {}),
    ...(changedFiles === undefined ? {} : { changedFiles }),
    ...(budget === undefined ? {} : { budget }),
    ...(chain === undefined ? {} : { chain }),
  });
  return 0;
}

async function runFlow(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      flow: { type: "string" },
      dir: { type: "string" },
      entry: { type: "string" },
      scope: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });

  if (values.flow === undefined || values.flow === "") {
    throw new UsageError(
      'inspect --flow needs the request to ask about. Try: suss inspect --flow "GET https://shop.example.com/api/orders/123" --dir summaries/',
    );
  }

  return await inspectFlow({
    request: values.flow,
    ...(values.dir !== undefined ? { dir: values.dir } : {}),
    ...(positionals.length > 0 ? { file: positionals[0] } : {}),
    ...(values.entry !== undefined ? { entry: values.entry } : {}),
    ...(values.scope !== undefined ? { scope: values.scope } : {}),
    ...(values.json === true ? { json: true } : {}),
  });
}

/**
 * Runs `suss check` over its own flags and resolves to its exit code.
 * Exported so an intent document can say what the command promises.
 */
export async function runCheck(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
      output: { type: "string", short: "o" },
      dir: { type: "string" },
      at: { type: "string" },
      intent: { type: "string" },
      since: { type: "string" },
      base: { type: "string" },
      "changed-files": { type: "string" },
      all: { type: "boolean" },
      "fail-on": { type: "string" },
      confidence: { type: "string" },
      "allow-empty": { type: "boolean" },
      "fail-on-empty": { type: "boolean" },
      "fail-on-unpaired": { type: "string" },
      "fail-on-unreadable": { type: "boolean" },
      sussignore: { type: "string" },
      "no-suppressions": { type: "boolean" },
      ...READ_LIMIT_OPTIONS,
    },
    allowPositionals: true,
  });

  if (values["fail-on-empty"] === true) {
    refuseFailOnEmpty();
  }

  const limits = readLimitChoices(values);
  const failOn = values["fail-on"] as
    | "error"
    | "warning"
    | "info"
    | "none"
    | undefined;
  if (
    failOn !== undefined &&
    failOn !== "error" &&
    failOn !== "warning" &&
    failOn !== "info" &&
    failOn !== "none"
  ) {
    throw new UsageError(
      `--fail-on takes "error", "warning", "info", or "none". It got "${failOn}".`,
    );
  }

  const confidence = parseConfidenceFlag(values.confidence);

  // --all stays out of `shared` because checkAt reports on one thing and
  // always prints it in full.
  const all = values.all === true ? { all: true } : {};

  const shared = {
    ...(values.json === true ? { json: true } : {}),
    ...(values.output !== undefined ? { output: values.output } : {}),
    ...(failOn !== undefined ? { failOn } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(values.sussignore !== undefined
      ? { sussignore: values.sussignore }
      : {}),
    ...(values["no-suppressions"] === true ? { noSuppressions: true } : {}),
    ...(values["allow-empty"] === true ? { allowEmpty: true } : {}),
    ...(values["fail-on-unpaired"] !== undefined
      ? { failOnUnpaired: values["fail-on-unpaired"] }
      : {}),
    ...(values["fail-on-unreadable"] === true
      ? { failOnUnreadable: true }
      : {}),
  };

  if (values.at !== undefined && values.intent !== undefined) {
    throw new UsageError(
      "--at reports on one thing and --intent scores every boundary intent against the code, so they cannot run together. Run them one at a time.",
    );
  }

  if (values.at !== undefined && values.since !== undefined) {
    throw new UsageError(
      "--at reports on one thing and --since reports what changed across the whole folder, so they cannot run together. Run them one at a time.",
    );
  }

  refuseWithBase(values, positionals);
  const project = await projectForBase(values);
  const earlier = await earlierRunFor(values, project?.root ?? process.cwd());

  const checkFolder = (dir: string, projectRoot?: string): number => {
    const from = projectRoot === undefined ? { dir } : { dir, projectRoot };
    if (values.at !== undefined) {
      const scoped = checkAt({ ...from, at: values.at, ...shared });
      return exitCodeOf(scoped.hasErrors ? "findings" : "passed");
    }
    const result = checkDir({
      ...from,
      ...shared,
      ...all,
      ...(values.intent !== undefined ? { intent: values.intent } : {}),
      ...earlier,
    });
    return exitCodeOf(result.outcome);
  };

  if (values.dir !== undefined && positionals.length > 0) {
    throw new UsageError(
      `--dir pairs every summary file in a folder, and files given after it would go unread. Put ${positionals.join(" ")} in the folder, or drop --dir to compare two files.`,
    );
  }

  if (project?.readsHead === true) {
    return await withProjectRead(
      checkFolder,
      project.root,
      sayNothingMatched,
      limits,
    );
  }

  if (values.dir !== undefined) {
    return checkFolder(values.dir);
  }

  // With no files given, extract the current project and check that.
  if (positionals.length === 0) {
    return await withProjectRead(
      checkFolder,
      process.cwd(),
      (root) => exitCodeOf(checkEmptyProject(root, shared).outcome),
      limits,
    );
  }

  if (values.at !== undefined) {
    throw new UsageError(
      "--at narrows a run over a folder of summaries, so give it --dir or leave out the files. Try: suss check --at src/editions/dao.ts:43",
    );
  }

  if (values.intent !== undefined) {
    throw new UsageError(
      "--intent checks your intent docs against code summaries, so give it --dir or leave out the files. Try: suss check --intent intent/",
    );
  }

  if (values.since !== undefined) {
    throw new UsageError(
      "--since compares a folder of summaries with an earlier one, so give it --dir or leave out the files. Try: suss check --dir .suss/after --since .suss/before",
    );
  }

  if (positionals.length < 2) {
    throw new UsageError(
      "check compares two sides of a boundary. Pass both files, or a folder holding them:\n  suss check summaries/api.json summaries/web.json\n  suss check --dir summaries/",
    );
  }

  const result = check({
    providerFile: positionals[0],
    consumerFile: positionals[1],
    ...shared,
    ...all,
  });
  return exitCodeOf(result.outcome);
}

/** The flags `check` reads to find the earlier run, as the argument parser returns them. */
interface EarlierRunFlags {
  at?: string;
  intent?: string;
  since?: string;
  base?: string;
  "changed-files"?: string;
}

/** The flags `--base` and `--changed-files` cannot run with, refused before anything is read. */
function refuseWithBase(values: EarlierRunFlags, positionals: string[]): void {
  const narrowing = values.base ?? values["changed-files"];
  if (values.base !== undefined && values.since !== undefined) {
    throw new UsageError(
      "--base reads the earlier run out of git, so it takes the place of --since. Pass one of them.",
    );
  }

  if (values.base !== undefined && values["changed-files"] !== undefined) {
    throw new UsageError(
      "--base lists the changed files from git, so it takes the place of --changed-files. Pass one of them.",
    );
  }

  if (values["changed-files"] !== undefined && values.since === undefined) {
    throw new UsageError(CHANGED_FILES_NEED_SINCE);
  }

  if (narrowing !== undefined && values.at !== undefined) {
    throw new UsageError(
      "--at reports on one thing and --base and --changed-files report what one change did to the whole folder, so they cannot run together. Run them one at a time.",
    );
  }

  if (values.base !== undefined && values.intent !== undefined) {
    throw new UsageError(
      "--base reports what changed between two revisions and --intent scores the code against your intent docs, so they cannot run together. Run them one at a time.",
    );
  }

  if (narrowing !== undefined && positionals.length > 0) {
    throw new UsageError(
      "--base and --changed-files narrow a run over a folder of summaries, so give them --dir or leave out the files. Try: suss check --base origin/main",
    );
  }
}

/**
 * The project `--base` reads at both revisions. `--dir` gives it when the
 * folder is a project rather than a folder of summaries, and then the
 * working tree is read from it too. Otherwise it is the working
 * directory, and a summaries folder from another repository is refused,
 * since its base would be a commit of a different history.
 */
async function projectForBase(
  values: EarlierRunFlags & { dir?: string },
): Promise<{ root: string; readsHead: boolean } | undefined> {
  if (values.base === undefined) {
    return undefined;
  }

  const here = process.cwd();
  if (values.dir === undefined) {
    return { root: here, readsHead: false };
  }

  const dir = path.resolve(values.dir);
  if (await isProjectFolder(dir)) {
    return { root: dir, readsHead: true };
  }

  const summariesIn = repositoryOf(dir);
  if (summariesIn !== null && summariesIn !== repositoryOf(here)) {
    throw new UsageError(
      `${values.dir} is a folder of summaries in the git repository at ${summariesIn}, and --base reads ${values.base} from the repository the command runs in. Run it from that repository, or pass the project folder itself: suss check --dir <project> --base ${values.base}`,
    );
  }
  return { root: here, readsHead: false };
}

/** A folder a pack matches, as opposed to a folder of summaries. */
async function isProjectFolder(dir: string): Promise<boolean> {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return false;
  }
  return (await declaredReads(dir)).reads.length > 0;
}

/**
 * The earlier run to compare with: a folder from `--since`, or the base
 * revision `--base` reads out of git, with the files changed since it.
 */
async function earlierRunFor(
  values: EarlierRunFlags,
  project: string,
): Promise<{
  since?: string;
  changedFiles?: string[];
  base?: BaseRevision;
}> {
  if (values.base !== undefined) {
    const { summaryDir, changedFiles, ...base } = await readBase(
      project,
      values.base,
    );
    return { since: summaryDir, changedFiles, base };
  }
  return {
    ...(values.since !== undefined ? { since: values.since } : {}),
    ...(values["changed-files"] !== undefined
      ? { changedFiles: readChangedFiles(values["changed-files"]) }
      : {}),
  };
}

async function runAsk(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      project: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      output: { type: "string", short: "o" },
    },
    allowPositionals: true,
  });

  // The question comes first, then an optional summaries file. With no
  // question, ask prints the list of questions it accepts.
  const question = positionals[0];
  if (question === undefined) {
    return ask({
      question: "",
      ...(values.json === true ? { json: true } : {}),
      ...(values.output !== undefined ? { output: values.output } : {}),
    });
  }

  const whyPacks = await preloadForQuestion(question, values.project);

  const file = positionals[1];
  const asked = {
    question,
    ...(values.project !== undefined ? { project: values.project } : {}),
    ...(whyPacks !== undefined ? { whyPacks } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(values.json === true ? { json: true } : {}),
    ...(values.all === true ? { all: true } : {}),
    ...(values.output !== undefined ? { output: values.output } : {}),
  };
  if (values.dir !== undefined) {
    return ask({ ...asked, dir: values.dir });
  }
  // With no summaries given, read the project first, as a bare check does.
  if (file === undefined && readsSummaries(question)) {
    return await withProjectRead(
      (dir) => ask({ ...asked, dir }),
      path.resolve(values.project ?? process.cwd()),
    );
  }
  return ask(asked);
}

async function runCorroborate(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      experimental: { type: "boolean" },
      project: { type: "string", short: "p" },
      dir: { type: "string" },
      framework: { type: "string", short: "f", multiple: true },
      output: { type: "string", short: "o" },
      runs: { type: "string" },
      attempts: { type: "string" },
    },
    allowPositionals: true,
  });

  if (values.experimental !== true) {
    process.stderr.write(
      "corroborate is experimental, and its scope and output will change. Pass --experimental to run it anyway.\n",
    );
    return 1;
  }

  if (
    values.project !== undefined &&
    !existsSync(path.resolve(values.project))
  ) {
    process.stderr.write(
      `No tsconfig at ${path.resolve(values.project)}. Leave -p off to read the current directory instead.\n`,
    );
    return 1;
  }
  if (values.dir !== undefined && !existsSync(path.resolve(values.dir))) {
    process.stderr.write(`No directory at ${path.resolve(values.dir)}.\n`);
    return 1;
  }

  const given = values.framework ?? [];
  const picked: PickedRead | null =
    given.length > 0
      ? { frameworks: given, tsconfig: values.project }
      : await packsFromProject({
          command: "corroborate",
          root: path.resolve(values.dir ?? process.cwd()),
          ...(values.project !== undefined ? { tsconfig: values.project } : {}),
        });
  if (picked === null) {
    return 1;
  }
  const { frameworks, tsconfig, dir = values.dir } = picked;

  const runs = values.runs !== undefined ? Number(values.runs) : undefined;
  const attempts =
    values.attempts !== undefined ? Number(values.attempts) : undefined;
  if (runs !== undefined && !(Number.isInteger(runs) && runs > 0)) {
    process.stderr.write("--runs takes a positive whole number.\n");
    return 1;
  }
  if (attempts !== undefined && !(Number.isInteger(attempts) && attempts > 0)) {
    process.stderr.write("--attempts takes a positive whole number.\n");
    return 1;
  }

  const result = await corroborate({
    ...(tsconfig !== undefined ? { tsconfig } : {}),
    ...(dir !== undefined ? { dir } : {}),
    frameworks,
    ...(values.output !== undefined ? { output: values.output } : {}),
    ...(runs !== undefined ? { runs } : {}),
    ...(attempts !== undefined ? { attempts } : {}),
  });
  return result.refuted > 0 ? 1 : 0;
}

async function runContract(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      output: { type: "string", short: "o" },
      "code-scope": { type: "string", multiple: true },
      "allow-empty": { type: "boolean" },
    },
    allowPositionals: true,
  });

  const from = values.from as ContractSource | undefined;
  if (from === undefined) {
    process.stderr.write(
      "contract needs --from, so it knows how to read the file. Try: suss contract --from openapi openapi.yaml\n",
    );
    return 1;
  }
  const SUPPORTED_FROM: ContractSource[] = [
    "openapi",
    "cloudformation",
    "terraform",
    "serverless",
    "storybook",
    "appsync",
    "prisma",
    "graphql",
    "graphql-documents",
    "wrangler",
  ];
  if (!SUPPORTED_FROM.includes(from)) {
    process.stderr.write(
      `suss cannot read "${from}" contracts. It reads: ${SUPPORTED_FROM.join(", ")}.\n`,
    );
    return 1;
  }

  if (positionals.length === 0) {
    process.stderr.write(
      `contract needs the file to read. Try: suss contract --from ${from} <path>\n`,
    );
    return 1;
  }

  const codeScopes = parsedCodeScopes(values["code-scope"] as string[]);
  if (codeScopes === null) {
    process.stderr.write(
      "--code-scope takes a unit and the directory its code is in. Try: --code-scope api/web=services/api\n",
    );
    return 1;
  }

  const summaries = await contract({
    from,
    spec: positionals[0],
    ...(values.output !== undefined ? { output: values.output } : {}),
    ...(Object.keys(codeScopes).length > 0 ? { codeScopes } : {}),
  });
  // An empty file would reach check as a side with nothing on it, and
  // check would report no findings as if both sides agreed.
  if (summaries.length === 0 && values["allow-empty"] !== true) {
    process.stderr.write(
      `Failing because suss didn't read a boundary from ${positionals[0]}. Pass --allow-empty when that is expected.\n`,
    );
    return 1;
  }
  return 0;
}

/**
 * The directory of each unit's code, keyed by instance name, or null when
 * a pair was not written as `<instance>=<dir>`.
 */
function parsedCodeScopes(
  written: string[] | undefined,
): Record<string, string> | null {
  const scopes: Record<string, string> = {};
  for (const pair of written ?? []) {
    const at = pair.indexOf("=");
    const instance = pair.slice(0, at);
    const directory = pair.slice(at + 1);
    if (at < 1 || directory.length === 0) {
      return null;
    }
    scopes[instance] = directory;
  }
  return scopes;
}

async function runInfer(args: string[]): Promise<number> {
  const sub = args[0];
  const kind = sub === undefined ? undefined : INFER_KINDS[sub];
  if (kind === undefined) {
    process.stderr.write(
      sub === undefined
        ? "infer needs the artifact to draft. Try: suss infer stub <package>\n"
        : `There is no "infer ${sub}". infer has stub, intent and prd.\n`,
    );
    return 1;
  }

  return await kind(args.slice(1));
}

const INFER_KINDS: Record<
  string,
  (args: string[]) => number | Promise<number>
> = {
  stub: runInferStub,
  intent: runInferIntent,
  prd: runInferPrd,
};

async function runInferStub(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      project: { type: "string", short: "p" },
      dir: { type: "string" },
      output: { type: "string", short: "o" },
    },
    allowPositionals: true,
  });

  const packageName = positionals[0];
  if (packageName === undefined) {
    process.stderr.write(
      "infer stub needs the package to draft for. Try: suss infer stub @acme/kit\n",
    );
    return 1;
  }

  return await stubDraft({
    package: packageName,
    ...(values.project !== undefined ? { tsconfig: values.project } : {}),
    ...(values.dir !== undefined ? { dir: values.dir } : {}),
    ...(values.output !== undefined ? { output: values.output } : {}),
  });
}

function runInferIntent(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      out: { type: "string", short: "o" },
      into: { type: "string" },
    },
  });

  if (values.from === undefined) {
    process.stderr.write(
      "infer intent needs --from, the summaries to read. Try: suss infer intent --from summaries.json --out intent/\n",
    );
    return 1;
  }

  return intentDraft({
    from: values.from,
    ...(values.out !== undefined ? { out: values.out } : {}),
    ...(values.into !== undefined ? { into: values.into } : {}),
  });
}

function runIntent(args: string[]): number {
  const sub = args[0];
  const read = sub === undefined ? undefined : INTENT_READS[sub];
  if (read === undefined) {
    process.stderr.write(
      sub === undefined
        ? "intent needs what to read. Try: suss intent outcomes --from intent/\n"
        : `There is no "intent ${sub}". intent has outcomes, check and keep.\n`,
    );
    return 1;
  }

  return read(args.slice(1));
}

const INTENT_READS: Record<string, (args: string[]) => number> = {
  outcomes: runIntentOutcomes,
  check: runIntentCheck,
  keep: runIntentKeep,
};

function runIntentCheck(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      before: { type: "string" },
      after: { type: "string" },
      prompts: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const [changes] = positionals;
  if (
    changes === undefined ||
    values.before === undefined ||
    values.after === undefined
  ) {
    throw new UsageError(
      "intent check needs the change list and the summaries on both sides. Try: suss intent check changes.yaml --before .suss/before --after .suss/after",
    );
  }

  return intentCheckCommand({
    changes,
    before: values.before,
    after: values.after,
    ...(values.prompts !== undefined ? { prompts: values.prompts } : {}),
    ...(values.json === true ? { json: true } : {}),
  });
}

function runIntentKeep(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      audience: { type: "string" },
      into: { type: "string" },
    },
  });
  const [changes] = positionals;
  if (
    changes === undefined ||
    values.dir === undefined ||
    values.audience === undefined
  ) {
    throw new UsageError(
      'intent keep needs the change list, the summaries of the code now, and who calls the boundaries. Try: suss intent keep changes.yaml --dir .suss/now --audience "the web client"',
    );
  }

  return intentKeep({
    changes,
    dir: values.dir,
    audience: values.audience,
    ...(values.into !== undefined ? { into: values.into } : {}),
  });
}

function runIntentOutcomes(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      json: { type: "boolean" },
    },
  });

  if (values.from === undefined) {
    throw new UsageError(
      "intent outcomes needs --from, the folder of intent docs to read. Try: suss intent outcomes --from intent/",
    );
  }

  return intentOutcomesCommand({
    from: values.from,
    ...(values.json === true ? { json: true } : {}),
  });
}

function runInferPrd(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      out: { type: "string", short: "o" },
      into: { type: "string" },
    },
  });

  if (values.from === undefined) {
    process.stderr.write(
      "infer prd needs --from, the curated boundary intent to read. Try: suss infer prd --from intent/\n",
    );
    return 1;
  }

  return prdDraft({
    from: values.from,
    ...(values.out !== undefined ? { out: values.out } : {}),
    ...(values.into !== undefined ? { into: values.into } : {}),
  });
}
