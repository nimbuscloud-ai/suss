/**
 * What a library's own guard, pipe or middleware sends when it turns a
 * request away:
 *
 *   app.use("/admin/*", basicAuth({ username, password }))  // 401
 *   @Param("id", ParseIntPipe)                              // 400
 *
 * suss has no source for one, so its pack lists what it sends and which
 * arguments change that. An adapter finds the library's export in the
 * code, reads the arguments, and puts what `libraryOutcomes` gives on the
 * wrapper reference. Composition treats it from there as it treats a
 * wrapper the project wrote.
 */

import type {
  LibraryOutcomes,
  LibraryRefusalRead,
  RaisedClass,
} from "@suss/behavioral-ir";
import type {
  ArgumentPlace,
  LibraryVersions,
  WrapperRefusal,
} from "./framework.js";

/**
 * What one of a library's wrappers sends instead of handing the request
 * on. An export whose statuses changed has an entry for each range of
 * versions, and suss uses the one for the project's version. When it
 * doesn't know the version, every entry applies, and what they disagree
 * on is low confidence. A version outside every range leaves the export
 * unread.
 */
export interface LibraryRefusals {
  /** The versions this was checked with. */
  readonly versions: LibraryVersions;
  /** Each way it turns a request away, in the order it checks them. Empty for one that never responds. */
  readonly refuses: readonly LibraryRefusal[];
  /**
   * Why it may send something this list doesn't have, as part of a
   * sentence: "a passport strategy can send another status". The route
   * then keeps a gap. Leave it out when the list is all it sends.
   */
  readonly mayAlso?: string;
}

/** The same for an export the code imports, by its module and the name it has there. */
export interface LibraryWrapper extends LibraryRefusals {
  readonly module: string;
  readonly name: string;
  /**
   * The method that gives the wrapper, for one built in steps: `build` in
   * `new ParseFilePipeBuilder().addMaxSizeValidator(...).build()`. `name`
   * is then the builder's class.
   */
  readonly method?: string;
  /**
   * The library's decorators that can turn the wrapper off for a route,
   * `SkipThrottle` for NestJS's `ThrottlerGuard`. What it sends is in
   * doubt on a route that has one, since the arguments may say otherwise.
   */
  readonly turnedOffBy?: readonly string[];
}

/** One way a library's wrapper turns a request away. */
export interface LibraryRefusal {
  /**
   * The request it turns away: "the request has no valid credentials".
   * This becomes a condition in the summary of every route behind the
   * wrapper, so write it from the request's side and don't reword it
   * later, since a changed sentence is a changed summary. Entries for two
   * ranges of versions use the same words for the same request.
   */
  readonly when: string;
  readonly status: number;
  /** The argument that sets another status, `{ at: 0, property: ["statusCode"] }`. */
  readonly statusFrom?: ArgumentPlace;
  /** Arguments that replace the whole response, such as a `handler` function. */
  readonly replacedBy?: readonly ArgumentPlace[];
  /** It turns the request away only when this is passed. */
  readonly onlyWith?: PassedArgument;
  /** It lets the request through when this is passed, as `auto_error=False` does. */
  readonly offWith?: PassedArgument;
  /**
   * The class it throws, then the classes that one extends, nearest
   * first, so an error handler for any of them gets it. Each is spelled
   * the way the adapter spells a class it reads, `hono.HTTPException` in
   * TypeScript. Leave it out for one that writes the response itself.
   *
   * It's by status where the status picks the class: NestJS throws an
   * `UnprocessableEntityException` for an `errorHttpStatusCode` of 422.
   */
  readonly raises?:
    | readonly string[]
    | Readonly<Record<number, readonly string[]>>;
  /** The fields of the exception that have the status, for an error handler that sends `err.status`. */
  readonly statusFields?: readonly string[];
}

/** An argument, and the value of it that counts. Without `is`, any value but `false` and `null` does. */
export interface PassedArgument {
  readonly argument: ArgumentPlace;
  readonly is?: string | number | boolean;
}

/**
 * What the code passes at one place. `passed` is a value that is there
 * and isn't one constant, such as a function. `unread` is for when suss
 * can't tell whether anything is there, as for every property of
 * `options` in `rateLimit(options)` where `options` comes from code it
 * didn't read. `text` is the source of what it couldn't settle. It ends
 * up in the summary, so for a function written in place an adapter gives
 * the option's name instead of the whole body.
 */
export type PassedValue =
  | { readonly is: "absent" }
  | {
      readonly is: "constant";
      readonly value: string | number | boolean | null;
    }
  | { readonly is: "passed"; readonly text: string }
  | { readonly is: "unread"; readonly text: string };

/** What only an adapter can say about a place the code applies a library's wrapper. */
export interface LibraryWrapperReading {
  /** Whether the project runs one of these versions. "unknown" when what it declares allows others too. */
  runs(versions: LibraryVersions): "yes" | "no" | "unknown";
  argument(place: ArgumentPlace): PassedValue;
}

/**
 * What a library's wrapper sends where the code applies it, from every
 * entry its pack has for the export. Null when the project runs a version
 * that none of them covers.
 */
export function libraryOutcomes(
  entries: readonly LibraryRefusals[],
  reading: LibraryWrapperReading,
): LibraryOutcomes | null {
  const read = entriesApplying(entries, reading).map((entry) => ({
    versions: entry.versions,
    outcomes: outcomesOf(entry, reading),
  }));
  if (read.length === 0) {
    return null;
  }

  const refuses = read.flatMap(({ outcomes }) =>
    outcomes.refuses.map((refusal) =>
      read.every((other) => sends(other.outcomes, refusal))
        ? refusal
        : withReason(refusal, versionDoubt(read, refusal.when)),
    ),
  );
  return {
    refuses: distinct(refuses),
    ...mayAlsoFor(read.flatMap(({ outcomes }) => outcomes.mayAlso ?? [])),
  };
}

/** The entry for the project's version, or every entry that may be the one. */
function entriesApplying(
  entries: readonly LibraryRefusals[],
  reading: LibraryWrapperReading,
): readonly LibraryRefusals[] {
  const placed = entries.map((entry) => ({
    entry,
    runs: reading.runs(entry.versions),
  }));
  const surely = placed.find(({ runs }) => runs === "yes");
  if (surely !== undefined) {
    return [surely.entry];
  }
  return placed.flatMap(({ entry, runs }) => (runs === "no" ? [] : [entry]));
}

function outcomesOf(
  { refuses, mayAlso }: LibraryRefusals,
  reading: LibraryWrapperReading,
): LibraryOutcomes {
  const read = refuses.flatMap(
    (refusal) => refusalRead(refusal, reading) ?? [],
  );
  return {
    refuses: read.map(({ refusal }) => refusal),
    ...mayAlsoFor([
      ...(mayAlso === undefined ? [] : [mayAlso]),
      ...read.flatMap(({ mayChange }) => mayChange ?? []),
    ]),
  };
}

interface RefusalRead {
  refusal: LibraryRefusalRead;
  /** Why it may send another response to the same request, for an argument suss couldn't read. */
  mayChange: string | null;
}

/** What one refusal comes to for what the code passes, or null when that turns it off. */
function refusalRead(
  refusal: LibraryRefusal,
  reading: LibraryWrapperReading,
): RefusalRead | null {
  const only =
    refusal.onlyWith === undefined ? "yes" : given(refusal.onlyWith, reading);
  const off =
    refusal.offWith === undefined ? "no" : given(refusal.offWith, reading);
  if (only === "no" || off === "yes") {
    return null;
  }

  const sent = responseSent(refusal, reading);
  const raised = raisedBy(refusal, sent);
  const doubt = doubtFrom(sent.unread, unreadTexts([only, off]));
  return {
    refusal: {
      when: refusal.when,
      status: sent.status,
      ...(raised === undefined ? {} : { raised }),
      ...(doubt === null ? {} : { doubt }),
    },
    mayChange: doubtFrom(sent.unread, []),
  };
}

/** Why a refusal may not happen as listed, from the source of each argument suss couldn't read that may change it or turn it off. */
function doubtFrom(
  mayChange: readonly string[],
  mayTurnOff: readonly string[],
): string | null {
  if (mayTurnOff.length === 0) {
    return mayChange.length === 0
      ? null
      : unreadReason(mayChange, "change this response");
  }
  return mayChange.length === 0
    ? unreadReason(mayTurnOff, "turn this response off")
    : unreadReason(
        [...mayChange, ...mayTurnOff],
        "change this response or turn it off",
      );
}

/** Whether the code passes what counts, or the source text suss couldn't settle that from. */
type Given = "yes" | "no" | { unread: string };

function given(
  { argument, is }: PassedArgument,
  reading: LibraryWrapperReading,
): Given {
  const found = reading.argument(argument);
  if (found.is === "absent") {
    return "no";
  }

  if (found.is === "constant") {
    const counts =
      is === undefined
        ? found.value !== null && found.value !== false
        : found.value === is;
    return counts ? "yes" : "no";
  }
  return found.is === "passed" && is === undefined
    ? "yes"
    : { unread: found.text };
}

interface ResponseSent {
  status: LibraryRefusalRead["status"];
  /** Whether an argument replaces the response, and with it the exception. */
  replaced: boolean;
  /** The source text of each argument that may change it and couldn't be read. */
  unread: string[];
}

function responseSent(
  { status, statusFrom, replacedBy = [] }: LibraryRefusal,
  reading: LibraryWrapperReading,
): ResponseSent {
  const replacing = replacedBy.map((argument) => ({
    argument,
    passed: given({ argument }, reading),
  }));
  const surely = replacing.find(({ passed }) => passed === "yes");
  if (surely !== undefined) {
    return {
      status: { unread: textOf(reading.argument(surely.argument)) },
      replaced: true,
      unread: [],
    };
  }

  const set: PassedValue =
    statusFrom === undefined ? { is: "absent" } : reading.argument(statusFrom);
  return {
    status: statusSet(set, status),
    replaced: false,
    unread: [
      ...unreadTexts(replacing.map(({ passed }) => passed)),
      ...(set.is === "unread" ? [set.text] : []),
    ],
  };
}

/** The status for what the code passes as one. It's the listed one where the code passes nothing, or suss can't tell. */
function statusSet(
  set: PassedValue,
  listed: number,
): LibraryRefusalRead["status"] {
  if (set.is === "passed") {
    return { unread: set.text };
  }

  if (set.is !== "constant" || set.value === null || set.value === false) {
    return listed;
  }
  return typeof set.value === "number" ? set.value : { unread: textOf(set) };
}

function textOf(found: PassedValue): string {
  if (found.is === "absent") {
    return "";
  }
  return found.is === "constant" ? JSON.stringify(found.value) : found.text;
}

/** The exception the framework throws for a refusal of its own, or undefined when it writes the response itself. */
export function refusalRaised(
  refusal: WrapperRefusal,
): RaisedClass | undefined {
  return raisedBy(refusal, { status: refusal.status, replaced: false });
}

/**
 * The exception a refusal throws. It may be of any class where the code
 * replaces the response, or where no class is listed for the status.
 */
function raisedBy(
  { raises, statusFields = [] }: Omit<WrapperRefusal, "status">,
  { status, replaced }: Omit<ResponseSent, "unread">,
): RaisedClass | undefined {
  if (raises === undefined) {
    return undefined;
  }

  const [exceptionType, ...exceptionAncestors] = replaced
    ? []
    : classesFor(raises, status);
  const known =
    exceptionType === undefined
      ? { exceptionType: "Error", ancestryIncomplete: true }
      : { exceptionType, exceptionAncestors };
  if (statusFields.length === 0) {
    return known;
  }

  if (typeof status !== "number") {
    return { ...known, statusUnread: [...statusFields] };
  }
  return {
    ...known,
    statusFields: Object.fromEntries(
      statusFields.map((field) => [field, status]),
    ),
  };
}

function classesFor(
  raises: NonNullable<LibraryRefusal["raises"]>,
  status: LibraryRefusalRead["status"],
): readonly string[] {
  if (isClassList(raises)) {
    return raises;
  }
  return typeof status === "number" ? (raises[status] ?? []) : [];
}

function isClassList(
  raises: NonNullable<LibraryRefusal["raises"]>,
): raises is readonly string[] {
  return Array.isArray(raises);
}

function unreadTexts(read: readonly Given[]): string[] {
  return read.flatMap((one) => (typeof one === "string" ? [] : [one.unread]));
}

function unreadReason(texts: readonly string[], may: string): string {
  const quoted = [...new Set(texts)].map((text) => `\`${text}\``).join(" or ");
  return `suss couldn't read ${quoted}, which may ${may}`;
}

/** The same refusals at low confidence for this reason, where only an adapter can tell whether they happen. */
export function doubtedOutcomes(
  outcomes: LibraryOutcomes,
  reason: string,
): LibraryOutcomes {
  return {
    ...outcomes,
    refuses: outcomes.refuses.map((refusal) => withReason(refusal, reason)),
  };
}

/** The refusal at low confidence for this reason, beside any it has already. */
function withReason(
  refusal: LibraryRefusalRead,
  reason: string,
): LibraryRefusalRead {
  const { doubt } = refusal;
  return {
    ...refusal,
    doubt: doubt === undefined ? reason : joined([doubt, reason]),
  };
}

function mayAlsoFor(reasons: readonly string[]): { mayAlso?: string } {
  return reasons.length === 0 ? {} : { mayAlso: joined([...new Set(reasons)]) };
}

function joined(reasons: readonly string[]): string {
  return reasons.join(", and ");
}

/** Whether these outcomes have the same refusal, whatever the doubt about it. */
function sends(
  { refuses }: LibraryOutcomes,
  refusal: LibraryRefusalRead,
): boolean {
  return refuses.some((one) => keyOf(one) === keyOf(refusal));
}

/** Each refusal once, since entries for two ranges of versions repeat what didn't change. */
function distinct(
  refuses: readonly LibraryRefusalRead[],
): LibraryRefusalRead[] {
  const kept = new Map<string, LibraryRefusalRead>();
  for (const one of refuses) {
    if (!kept.has(keyOf(one))) {
      kept.set(keyOf(one), one);
    }
  }
  return [...kept.values()];
}

function keyOf({ doubt: _doubt, ...refusal }: LibraryRefusalRead): string {
  return JSON.stringify(refusal);
}

/** Which versions send which status for one request, when suss doesn't know the project's. */
function versionDoubt(
  read: readonly { versions: LibraryVersions; outcomes: LibraryOutcomes }[],
  when: string,
): string {
  const each = read.map(({ versions, outcomes }) => {
    const statuses = outcomes.refuses
      .filter((one) => one.when === when)
      .map(({ status }) =>
        typeof status === "number" ? String(status) : `\`${status.unread}\``,
      );
    const sent = statuses.length === 0 ? "nothing" : statuses.join(" or ");
    return `${versions.library} ${versions.versions} sends ${sent} here`;
  });
  return `${each.join(" and ")}, and suss doesn't know which version the project runs`;
}
