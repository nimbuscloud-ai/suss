/**
 * The method a class has under a name, its bases' included, for a walk
 * that looks a method up on a subclass the call was sent to rather than
 * on the class the calling method is written in.
 */

import { askResolution, noteLookup } from "./program.js";
import { MEMBERS_QUESTION } from "./receiverSelf.js";

import type { Database, OnDemandRules } from "@suss/datalog";

/**
 * The member a class has under a name, its bases' included, once the
 * members a nearer one overrides are set aside. Null when there is none,
 * or more than one, as with two bases that both write it.
 */
export function memberOf(
  db: Database,
  classKey: string,
  name: string,
  program: OnDemandRules,
): string | null {
  askResolution(db, [classKey], MEMBERS_QUESTION, program);
  const overridden = new Set(
    db
      .lookup("wantedMemberOverridden", 0, classKey)
      .filter((row) => String(row[1]) === name)
      .map((row) => String(row[2])),
  );
  const found = [
    ...new Set(
      db
        .lookup("wantedMemberOf", 0, classKey)
        .filter((row) => String(row[1]) === name)
        .map((row) => String(row[2]))
        .filter((held) => !overridden.has(held)),
    ),
  ];
  const [only] = found;
  return found.length === 1 && only !== undefined ? only : null;
}

const MEMBER_NAMED = "memberNamed ";

/**
 * Whether anything in the run has a member of this name. A project that
 * never writes a `__getitem__` or a `[]` has no subscript that runs one,
 * and this says so without a question about each subscript.
 */
export function hasMemberNamed(db: Database, name: string): boolean {
  const found = describeMemberNamed(db, name);
  noteLookup(db, `${MEMBER_NAMED}${name}`, found);
  return found === "some";
}

/** What an earlier run noted through `hasMemberNamed`, looked up in this run. Null for a note of another kind. */
export function memberNamedAgain(db: Database, id: string): string | null {
  return id.startsWith(MEMBER_NAMED)
    ? describeMemberNamed(db, id.slice(MEMBER_NAMED.length))
    : null;
}

function describeMemberNamed(db: Database, name: string): string {
  return db.lookup("holdsProperty", 1, name).length > 0 ? "some" : "none";
}
