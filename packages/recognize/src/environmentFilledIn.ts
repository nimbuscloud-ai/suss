/**
 * The environment reads that each call decides the variable of, for an
 * adapter that states every file's facts before anybody asks. They are
 * worked out once for a run, because a project has a handful of reads
 * with a computed key and thousands of calls.
 *
 * What a call decides can change when a file far from it is edited. So a
 * reader notes what the whole file of the call got, and a later run works
 * the same text out again and compares.
 */

import { fileOfKey } from "@suss/resolution";

import { readsFilledIn } from "./filledIn.js";

import type { UnreadReason } from "@suss/behavioral-ir";
import type { ReadFilledIn } from "@suss/extractor";
import type { Blank, CallerSource } from "./filledIn.js";

/** What this asks of an adapter beyond what the walk asks. */
export interface EnvironmentSource<N extends object> extends CallerSource<N> {
  /** The reads whose key the program works out, each with the key as written. */
  keys(): readonly Blank<N>[];
  /** Whether the program copes with the read at this key coming back empty. */
  copes(site: string): boolean;
  /** Tells whoever keeps track of what this run's work depended on, if anybody does. */
  noteLookup(id: string, found: () => string): void;
}

/** What is known about the calls and the reads that are written in one file. */
interface FileFilledIn {
  readonly calls: Map<string, readonly ReadFilledIn[]>;
  /** Why a read may have more callers than were found, by its site. */
  readonly unreadCallers: Map<string, UnreadReason>;
  /** The same as text, once somebody has asked for it. */
  text: string | null;
}

const LOOKUP = "envFilledIn ";

const NONE_DECIDED: ReadonlyMap<string, readonly ReadFilledIn[]> = new Map();

export class EnvironmentReads<N extends object> {
  private byFile: ReadonlyMap<string, FileFilledIn> | null = null;

  constructor(private readonly source: EnvironmentSource<N>) {}

  /**
   * Works the reads out before any file's work starts, so that no one
   * file is charged for every file's reads.
   */
  settle(): void {
    this.inFile("");
  }

  /** The environment reads whose variable the call at this key decides. */
  decidedAt(call: string): readonly ReadFilledIn[] {
    return this.decidedIn(fileOfKey(call)).get(call) ?? [];
  }

  /** The reads that the calls of one file decide the variable of, by call. */
  decidedIn(file: string): ReadonlyMap<string, readonly ReadFilledIn[]> {
    return this.lookUp(file)?.calls ?? NONE_DECIDED;
  }

  /** Why the read at this key may have callers that weren't found, or null when nothing says that it has. */
  unreadCallersOf(site: string): UnreadReason | null {
    return this.lookUp(fileOfKey(site))?.unreadCallers.get(site) ?? null;
  }

  private lookUp(file: string): FileFilledIn | undefined {
    this.source.noteLookup(`${LOOKUP}${file}`, () => this.textFor(file));
    return this.inFile(file);
  }

  /**
   * The same lookup `decidedAt` noted under `id`, made again in this run,
   * or null when `id` is not one of these.
   */
  lookupAgain(id: string): string | null {
    return id.startsWith(LOOKUP) ? this.textFor(id.slice(LOOKUP.length)) : null;
  }

  private inFile(file: string): FileFilledIn | undefined {
    this.byFile ??= this.workedOut();
    return this.byFile.get(file);
  }

  private workedOut(): ReadonlyMap<string, FileFilledIn> {
    const found = new Map<string, FileFilledIn>();
    const inFileOf = (key: string): FileFilledIn => {
      const file = fileOfKey(key);
      const known = found.get(file);
      if (known !== undefined) {
        return known;
      }
      const inFile = { calls: new Map(), unreadCallers: new Map(), text: null };
      found.set(file, inFile);
      return inFile;
    };
    const { byCall, unreadCallers } = readsFilledIn(
      this.source.keys(),
      this.source,
    );
    for (const [call, reads] of byCall) {
      inFileOf(call).calls.set(call, reads);
    }
    for (const [site, reason] of unreadCallers) {
      inFileOf(site).unreadCallers.set(site, reason);
    }
    return found;
  }

  /**
   * The same as text. It says which reads the program copes with, since a
   * call's read is defaulted only when every read it decides is.
   */
  private textFor(file: string): string {
    const inFile = this.inFile(file);
    if (inFile === undefined) {
      return "";
    }

    if (inFile.text !== null) {
      return inFile.text;
    }

    const decided = [...inFile.calls].flatMap(([call, reads]) =>
      reads.map(({ site, entries, unread }) =>
        JSON.stringify([call, site, entries, unread, this.source.copes(site)]),
      ),
    );
    const unread = [...inFile.unreadCallers].map((one) => JSON.stringify(one));
    inFile.text = [...decided, ...unread].sort().join("\n");
    return inFile.text;
  }
}
