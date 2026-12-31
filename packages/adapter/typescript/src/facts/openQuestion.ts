/**
 * The question a store is working on. It can be about several values,
 * and about more of them once a first answer is in. The store reads the
 * files the rules need while it works, and which files those are has to
 * follow from the question alone. Rows of earlier questions are still in
 * the database, so the demand of this one is found by following the notes
 * from its own rows.
 */

import {
  Database,
  deriveOnDemand,
  evaluate,
  type OnDemandRules,
  type Tuple,
} from "@suss/datalog";
import {
  ASKING_RELATIONS,
  closeGroup,
  closeIfFull,
  keepNotes,
  once,
  openGroup,
  RESOLUTION_QUESTIONS,
  RESOLUTION_RULES,
} from "@suss/resolution";

export class OpenQuestion {
  /** The rows that ask, by the relation they are in. */
  private readonly asked = new Map<string, Tuple[]>();

  constructor(
    private readonly db: Database,
    private readonly program: OnDemandRules,
  ) {
    keepNotes(db);
  }

  /** Ask with this row too, and say whether there is something to derive for it. */
  ask(asking: string, row: Tuple): boolean {
    const rows = this.asked.get(asking);
    if (rows === undefined) {
      this.asked.set(asking, [row]);
    } else {
      rows.push(row);
    }
    return this.db.add(asking, row) === "added";
  }

  derive(): void {
    openGroup(this.db, this.program).derive();
  }

  /** The first column of each row that the question led to in these demand relations. */
  waitingOn(
    relations: readonly string[],
  ): ReadonlyMap<string, readonly string[]> {
    const found = new Map<string, string[]>(
      relations.map((relation) => [relation, []]),
    );
    const group = openGroup(this.db, this.program);
    const leads = [...this.asked].flatMap(([asking, rows]) =>
      group.leadsOf(asking, rows),
    );
    group.walk(leads, ({ relation, key }) => {
      found.get(relation.name)?.push(String(key.tuple[0]));
    });
    return found;
  }

  /** The answers have been read. Says whether the rows went, which happens once there are too many. */
  finish(): boolean {
    this.asked.clear();
    return closeIfFull(this.db);
  }

  /** Drop the open group's derived rows between stages. */
  close(): void {
    this.asked.clear();
    closeGroup(this.db);
  }
}

const EXPORTS_QUESTION = "wantedExportsOf";
const EXPORTS_ANSWER = "wantedModuleExport";

/** The rules behind a module's export table and nothing else. */
const exportRules = once(
  () =>
    deriveOnDemand(
      [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS],
      [EXPORTS_ANSWER],
    ).rules,
);

/** What those rules read from source. Each has the module in its first column. */
const exportFacts = once((): readonly string[] => {
  const derived = new Set([
    ...ASKING_RELATIONS,
    ...exportRules().map((one) => one.head.relation),
  ]);
  const read = exportRules().flatMap((one) =>
    one.body.map((literal) => literal.relation),
  );
  return [...new Set(read)].filter((relation) => !derived.has(relation));
});

/**
 * A module's export table in the order of its own statements. The rows
 * that questions left are in the order the files were read, so the table
 * is derived again from what these modules export and nothing else. The
 * rows in `leftOut` are ones this file's own table works out itself.
 */
export function exportRowsInOrder(
  db: Database,
  filePath: string,
  modules: Iterable<string>,
  leftOut: Database,
): readonly Tuple[] {
  const alone = new Database();
  for (const module of modules) {
    for (const relation of exportFacts()) {
      for (const row of db.lookup(relation, 0, module)) {
        if (module !== filePath || !leftOut.has(relation, row)) {
          alone.add(relation, row);
        }
      }
    }
  }
  alone.add(EXPORTS_QUESTION, [filePath]);
  evaluate(alone, exportRules());
  return alone.lookup(EXPORTS_ANSWER, 0, filePath);
}
