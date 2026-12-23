/**
 * factsFromImport.ts: the facts a file states about what it does with one
 * file it imports, as text to compare before and after an edit.
 *
 * A fact refers to a node by its offsets, which move when a line is added
 * above it. Here a node is written as its own words and the facts it is
 * in, so moving a statement that nothing depends on changes nothing.
 */

import { createHash } from "node:crypto";

import { FACT_DIRECTIONS, type LeadsTo } from "./factDirections.js";

import type { StatedFact } from "@suss/adapter-typescript";

export interface StatedFile {
  readonly filePath: string;
  readonly text: string;
  /** The project files it imports. */
  readonly imports: ReadonlySet<string>;
  readonly facts: readonly StatedFact[];
}

export interface FactsFromImport {
  /** The same before and after an edit when nothing in the facts changed. */
  readonly compared: string;
  /** The facts with the source text of each node, for whoever reads a failure. */
  readonly readable: readonly string[];
}

/** The facts that lead from `target`, or from the file's own functions and classes when it is the file itself. */
export function factsFromImport(
  file: StatedFile,
  target: string,
): FactsFromImport {
  const nodes = new Nodes(file);
  const packageNames = namesFromPackages(file);
  // A file that binds a name to another file's function states that
  // function too. The other file's own facts cover it.
  const own = file.facts.filter(
    ({ row }) =>
      (row[0] === file.filePath || nodes.isOwn(row[0] ?? "")) &&
      !row.some((value) => packageNames.has(value)),
  );
  const following =
    target === file.filePath
      ? new Following(nodes, usesAmong(nodes, own), callablesIn(own))
      : new Following(nodes, own, broughtInFrom(nodes, own, target));
  return written(nodes, following, withoutLoneFacts(nodes, following.found()));
}

/**
 * What a file imports from a package. No file of the project declares it,
 * so the facts about it are left out and it is compared by its words, the
 * way a global name is.
 */
function namesFromPackages({ facts, imports }: StatedFile): Set<string> {
  return new Set(
    facts.flatMap(({ relation, row }) => {
      const direction = FACT_DIRECTIONS[relation];
      return direction?.kind === "imports" &&
        !imports.has(row[direction.module] ?? "")
        ? row.slice(0, 1)
        : [];
    }),
  );
}

/** The names an import of `target` brings in, and the nodes the checker found in it. */
function broughtInFrom(
  nodes: Nodes,
  facts: readonly StatedFact[],
  target: string,
): Set<string> {
  return new Set(
    facts.flatMap(({ relation, row }) => {
      const direction = FACT_DIRECTIONS[relation];
      const isImport =
        direction?.kind === "imports" && row[direction.module] === target;
      return [
        ...(isImport ? row.slice(0, 1) : []),
        ...row.filter((value) => nodes.spanOf(value)?.file === target),
      ];
    }),
  );
}

/** The functions and classes these facts say the file declares. */
function callablesIn(facts: readonly StatedFact[]): Set<string> {
  return new Set(
    facts.flatMap(({ relation, row }) =>
      CALLABLE.has(relation) ? row.slice(0, 1) : [],
    ),
  );
}

/**
 * The facts that can say a file uses something it declares. What is in a
 * class, what decorates it, what its methods do with `this` and what a
 * function is called are part of declaring them. A question about any of
 * those reads the file itself, so the run depends on the whole file.
 */
function usesAmong(nodes: Nodes, facts: readonly StatedFact[]): StatedFact[] {
  const classes = new Set(
    facts.flatMap(({ relation, row }) =>
      IN_A_CLASS.has(relation) ? row.slice(0, 1) : [],
    ),
  );
  return facts.filter(({ relation, row }) => {
    const [subject = "", value = "", , how] = row;
    const span = nodes.spanOf(subject);
    const named = nodes.spanOf(value);
    const isItsName =
      relation === "binds" &&
      span !== null &&
      named !== null &&
      nodes.isOwn(value) &&
      span.start >= named.start &&
      span.end < named.end;
    const isInClass = classes.has(subject) && PUTS_IN.has(relation);
    const isWrittenToThis = relation === "storesProperty" && how === "receiver";
    return !(
      DECLARES.has(relation) ||
      isInClass ||
      isWrittenToThis ||
      isItsName ||
      (span !== null && span.rest !== "")
    );
  });
}

interface Span {
  readonly file: string;
  readonly start: number;
  readonly end: number;
  /** What comes after the offsets, as in the key of a class's `this`. */
  readonly rest: string;
}

const NODE_KEY = /^(.*):(\d+)-(\d+)(.*)$/;

/** The values in a file's facts that are nodes, and which of them the file declares. */
class Nodes {
  private readonly spans = new Map<string, Span | null>();

  constructor(readonly file: StatedFile) {}

  spanOf(value: string): Span | null {
    const known = this.spans.get(value);
    if (known !== undefined) {
      return known;
    }
    const [, file, start, end, rest = ""] = NODE_KEY.exec(value) ?? [];
    const span =
      file === undefined
        ? null
        : { file, start: Number(start), end: Number(end), rest };
    this.spans.set(value, span);
    return span;
  }

  isOwn(value: string): boolean {
    return this.spanOf(value)?.file === this.file.filePath;
  }

  ownIn({ row }: StatedFact): string[] {
    return [...new Set(row.filter((value) => this.isOwn(value)))];
  }
}

/**
 * Why a value is followed. Something imported is in it ("used"), it goes
 * into such a value ("part"), it is called to make one ("called"), or a
 * function in it is given one ("given"). Two more go from a declaration
 * to its other uses. A write to one of them changes a value that goes
 * into a used one ("written"), and a call of one of them decides what
 * function a followed parameter is ("filled").
 */
type Why = "used" | "part" | "called" | "given" | "written" | "filled";

class Following {
  private readonly kept = new Set<StatedFact>();
  private readonly factsWith = new Map<string, StatedFact[]>();
  private readonly followed = new Map<string, Set<Why>>();
  private readonly pending: [string, Why][] = [];

  constructor(
    private readonly nodes: Nodes,
    facts: readonly StatedFact[],
    starts: ReadonlySet<string>,
  ) {
    for (const fact of facts) {
      for (const value of new Set(fact.row)) {
        this.factsWith.set(value, [...(this.factsWith.get(value) ?? []), fact]);
      }
    }
    for (const value of starts) {
      this.followed.set(value, new Set(["used"]));
      this.pending.push([value, "used"]);
    }
    for (let next = this.pending.pop(); next; next = this.pending.pop()) {
      const [value, why] = next;
      for (const fact of this.factsWith.get(value) ?? []) {
        this.through(fact, value, why);
      }
    }
  }

  /** The facts to compare. A function followed for its calls isn't called in `if (book)`, so that mention is left out. */
  found(): StatedFact[] {
    return [...this.kept].filter(({ relation, row: [mention = ""] }) => {
      const isBare =
        relation === "binds" && this.factsWith.get(mention)?.length === 1;
      return !(isBare && this.followed.get(mention)?.has("filled"));
    });
  }

  /** Whether a node's own text matters, and not only that a fact mentions it. */
  readsTextOf(node: string): boolean {
    const why = [...(this.followed.get(node) ?? [])];
    return (
      why.some((one) => one === "used" || one === "part" || one === "called") &&
      !this.hasFactsForItsParts(node)
    );
  }

  private hasFactsForItsParts(node: string): boolean {
    return (this.factsWith.get(node) ?? []).some(
      ({ relation, row }) => row[0] === node && LISTS_ITS_PARTS.has(relation),
    );
  }

  private follow(value: string | undefined, why: Why): void {
    if (value === undefined || !this.nodes.isOwn(value)) {
      return;
    }
    const known = this.followed.get(value) ?? new Set();
    if (!known.has(why)) {
      this.followed.set(value, known.add(why));
      this.pending.push([value, why]);
    }
  }

  private through(fact: StatedFact, value: string, why: Why): void {
    const { relation, row } = fact;
    const direction = FACT_DIRECTIONS[relation];
    if (direction === undefined) {
      this.kept.add(fact);
      for (const other of row) {
        this.follow(other, why);
      }
      return;
    }

    if (direction.kind === "leads") {
      this.lead(fact, direction, value, why);
      return;
    }

    if (direction.kind === "fills") {
      const parameter = row[direction.parameter];
      const owner = row[direction.of];
      if (parameter === value && why !== "used" && why !== "written") {
        this.kept.add(fact);
        this.follow(owner, "used");
        this.follow(owner, "filled");
      }
      if (owner === value && why === "given") {
        this.kept.add(fact);
        this.follow(parameter, "used");
      }
      return;
    }

    const isAbout =
      direction.kind === "about" &&
      row[direction.column] === value &&
      why === "used";
    if (isAbout || direction.kind === "imports") {
      this.kept.add(fact);
    }
  }

  private lead(
    fact: StatedFact,
    direction: LeadsTo,
    value: string,
    why: Why,
  ): void {
    const { row } = fact;
    const whole = row[direction.into];
    const parts = direction.from.map((column) => row[column]);
    if (why === "used" && parts.includes(value)) {
      this.kept.add(fact);
      this.follow(whole, "used");
      if (direction.takesAll) {
        this.follow(whole, "part");
      }
      if (direction.passes) {
        this.followAt(whole, "calls");
      }
      if (direction.changesIt && !direction.takesAll) {
        this.whatItIs(whole);
      }
    }
    if (parts.includes(value)) {
      this.toOtherUses(whole, direction, { isFirst: parts[0] === value, why });
    }
    if (whole !== value) {
      return;
    }

    const partsWhy = whyFollowParts(direction, why);
    if (partsWhy === "given" && this.isAdding(fact)) {
      return;
    }
    if (partsWhy !== null) {
      for (const part of parts) {
        this.follow(part, partsWhy);
      }
    }
    if (partsWhy !== null && partsWhy !== "given") {
      this.kept.add(fact);
    }
  }

  /** After `table.one = load`, every other use of `table` can get `load`, so its declaration is followed too. */
  private whatItIs(name: string | undefined): void {
    for (const { relation, row } of this.factsWith.get(name ?? "") ?? []) {
      const direction = FACT_DIRECTIONS[relation];
      const isName =
        direction?.kind === "leads" &&
        direction.isSame === true &&
        row[direction.into] === name;
      for (const column of isName ? direction.from : []) {
        const declared = row[column] ?? "";
        if (this.followed.get(declared)?.has("used") !== true) {
          this.follow(declared, "used");
          this.whatItIs(declared);
        }
      }
    }
  }

  /** `table.set("one", book)` puts `book` in the table, and isn't a call of what the table has. */
  private isAdding({ relation, row: [, added = ""] }: StatedFact): boolean {
    return (
      relation === "holdsUnderKey" &&
      (this.factsWith.get(added) ?? []).some(
        (one) => one.relation === "callArg" && one.row[2] === added,
      )
    );
  }

  /**
   * Goes from a followed value to `whole`, which is another use of it or a
   * call that has it. A call that is only given it, as `fill` is in
   * `fill(options); send(options)`, isn't compared. The README of the
   * adapter's `callers/` says why.
   */
  private toOtherUses(
    whole: string | undefined,
    { isSame, isInside, calls }: LeadsTo,
    { isFirst, why }: { isFirst: boolean; why: Why },
  ): void {
    if (isSame && why === "filled") {
      this.follow(whole, "filled");
    }
    if (isSame && why !== "used" && why !== "filled") {
      this.follow(whole, "written");
    }
    if (isInside && isFirst && why === "written") {
      this.follow(whole, "written");
    }
    if (calls && why === "filled") {
      this.followAt(whole, "passes");
    }
  }

  /** The functions called at `call`, or passed there, are given something that is followed. */
  private followAt(call: string | undefined, part: "calls" | "passes"): void {
    for (const { relation, row } of this.factsWith.get(call ?? "") ?? []) {
      const direction = FACT_DIRECTIONS[relation];
      if (
        direction?.kind === "leads" &&
        direction[part] === true &&
        row[direction.into] === call
      ) {
        for (const column of direction.from) {
          this.follow(row[column], "given");
        }
      }
    }
  }
}

/** Why the parts of a followed value are followed, or null when they don't matter. */
function whyFollowParts(direction: LeadsTo, why: Why): Why | null {
  if (why === "used") {
    return direction.changesIt ? partOf(direction) : null;
  }

  if (why === "part") {
    return direction.whenCalled ? null : partOf(direction);
  }

  if (why === "called") {
    return direction.isSame ? "called" : partOf(direction);
  }

  if (why === "written") {
    return direction.changesIt && !direction.takesAll ? "part" : null;
  }

  return why === "given" ? "given" : null;
}

function partOf(direction: LeadsTo): Why {
  return direction.calls ? "called" : "part";
}

/** The facts whose first column is a class. */
const IN_A_CLASS = new Set(["extendsNamed", "initializes"]);
/** The facts that say a node is something another line can call or make. */
const CALLABLE = new Set([...IN_A_CLASS, "func"]);
/** The facts that say what a class or an object has in it. */
const PUTS_IN = new Set(["holdsProperty", "storesProperty"]);
/** The facts whose first column is a node with facts of its own for what is inside it. */
const LISTS_ITS_PARTS = new Set([...CALLABLE, "objectValue", "holdsProperty"]);
/** The facts that say what a file declares, whether or not anything there calls it. */
const DECLARES = new Set([
  ...IN_A_CLASS,
  "decoratedWith",
  "containsFn",
  "exportsAs",
]);

/** Leaves out an import or a declaration that nothing else in the file uses. */
function withoutLoneFacts(
  nodes: Nodes,
  kept: readonly StatedFact[],
): StatedFact[] {
  const joined = new Set(
    kept
      .map((fact) => nodes.ownIn(fact))
      .filter((own) => own.length > 1)
      .flat(),
  );
  return kept.filter((fact) =>
    nodes.ownIn(fact).some((node) => joined.has(node)),
  );
}

/** How many facts apart two nodes with the same words can be and still get names of their own. */
const ROUNDS = 4;

function written(
  nodes: Nodes,
  following: Following,
  facts: readonly StatedFact[],
): FactsFromImport {
  const own = [...new Set(facts.flatMap((fact) => nodes.ownIn(fact)))];
  const line = (
    fact: StatedFact,
    nameOf: (node: string) => string | undefined,
  ): string =>
    [
      fact.relation,
      ...fact.row.map((value, column) =>
        nodes.isOwn(value)
          ? nameOf(value)
          : outsideValue(nodes, facts, fact, column),
      ),
    ].join(" ");

  let names = new Map(
    own.map((node) => [
      node,
      `${nodes.spanOf(node)?.rest} ${following.readsTextOf(node) ? wordsOf(nodes, node, own) : ""}`,
    ]),
  );
  for (let round = 0; round < ROUNDS; round += 1) {
    const known = names;
    names = new Map(
      own.map((node) => {
        const around = facts
          .filter(({ row }) => row.includes(node))
          .map((fact) =>
            line(fact, (one) => (one === node ? "itself" : known.get(one))),
          );
        return [
          node,
          shortened([known.get(node), ...distinct(around)].join("\n")),
        ];
      }),
    );
  }
  return {
    compared: distinct(
      facts.map((fact) => line(fact, (node) => names.get(node))),
    ).join("\n"),
    readable: distinct(
      facts.map((fact) => line(fact, (node) => startOf(nodes, node))),
    ),
  };
}

function distinct(lines: readonly string[]): string[] {
  return [...new Set(lines)].sort();
}

/** A value that isn't one of the file's own nodes: a name, another file's node, or a number. */
function outsideValue(
  nodes: Nodes,
  facts: readonly StatedFact[],
  { relation, row }: StatedFact,
  column: number,
): string {
  const value = row[column] ?? "";
  const direction = FACT_DIRECTIONS[relation];
  if (direction?.kind === "about" && direction.place === column) {
    const before = facts
      .filter((one) => one.relation === relation && one.row[0] === row[0])
      .map((one) => Number(one.row[column]))
      .filter((place) => place < Number(value));
    return `place ${new Set(before).size}`;
  }

  return nodes.spanOf(value)?.file ?? value;
}

/** A node's own text, without the text of the nodes inside it that these facts mention. */
function wordsOf(nodes: Nodes, node: string, own: readonly string[]): string {
  const { start, end } = nodes.spanOf(node) as Span;
  const inside = own
    .map((one) => nodes.spanOf(one) as Span)
    .filter(
      (one) =>
        one.start >= start &&
        one.end <= end &&
        one.end - one.start < end - start,
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let words = "";
  let at = start;
  for (const one of inside) {
    if (one.start >= at) {
      words += `${nodes.file.text.slice(at, one.start)}~`;
      at = one.end;
    }
  }
  return onOneLine(words + nodes.file.text.slice(at, end));
}

function startOf(nodes: Nodes, node: string): string {
  const { start, end } = nodes.spanOf(node) as Span;
  return `\`${onOneLine(nodes.file.text.slice(start, end)).slice(0, 40)}\``;
}

function onOneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

function shortened(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}
