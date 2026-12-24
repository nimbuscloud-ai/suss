/**
 * nameDeclaration.ts: where a name is declared, read from the facts.
 *
 * A name written once `binds` to its declaration, or to its value in a
 * language that has no declarations. A read of a name written more than
 * once binds to the value it has there, and `readsName` says which name
 * it reads. A caller that asks what the name is exported as, or where it
 * is declared, wants the declaration in both cases.
 */

/** The rows of a fact database, which is all this reads. */
interface FactRows {
  lookup(
    relation: string,
    column: number,
    value: string,
  ): readonly (readonly unknown[])[];
}

/** The keys the name at `key` may be declared under, without `key` itself. */
export function declarationKeysOf(db: FactRows, key: string): string[] {
  return ["readsName", "binds"].flatMap((relation) =>
    db.lookup(relation, 0, key).map((row) => String(row[1])),
  );
}
