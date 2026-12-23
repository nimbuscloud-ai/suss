# callers/

After an edit, suss keeps the summaries that the edit can't have changed. This folder decides that for one kind of change: an edited file that calls something in another file, passes it something else, or stops calling it.

```ts
// send.ts
export function send(options) {
  return fetch(options.path, { method: options.method });
}

// book.ts
import { send } from "./send";
const options = { method: "POST", path: "/parcels" };
send(options);
```

What suss says about `send` comes from `book.ts`, though `send.ts` never imports it. So a result that looked for the callers of `send.ts` records "callers of `send.ts`", and it goes stale when some file does something else with `send`.

For each file that `book.ts` imports, suss makes two hashes of what `book.ts` does with it. An edit to `book.ts` that leaves both hashes for `send.ts` as they were can't have changed what suss says about `send`.

The first run makes the hashes of every file, which adds up to 3.5% to it. Most files are never edited, but nearly every edit is the first one to its file, and without a hash to compare it with, the callers of everything `book.ts` imports would count as changed. On an app with 3,175 files, that is the difference between reading about 45 files again and about 600. A run with `--no-cache` makes no hashes, since it doesn't store anything.

## What goes into a hash

`importUses.ts` starts from the names an import brings in and follows them through the file. It goes to the names they're assigned to, the tables and lists they're put in, the parameters of local functions they're passed to, what those functions return, and the classes that extend them. Each statement it comes to is in the hash.

`fileText.ts` then adds what decides those statements. For `send(options)` that is the declaration of `options`, each write to it or to another name for it, and the bodies of the local functions it's built with. When `options` is a parameter, it's every place in the file that calls the function or passes it on. It adds the statements around them as well, for the condition the call runs under and the function or class it's in. Statements stay in the order the file has them. Another import that one of them uses goes in with its name and the file it leads to.

| Written in `book.ts` | In the hash for `send.ts` |
|---|---|
| `send(options)` | yes |
| `const options = { method: "POST" }`, when a call passes `options` | yes |
| `retry({ method: "PUT" })`, when `retry` passes its parameter to `send` | yes |
| `if (ready) {` around the call | its condition |
| `log("sent")` beside the call | no |
| `log(options)` beside the call | only when nothing uses what `send(options)` returns |
| Comments, blank lines and where a line is | no |
| The body of a function passed to `send` | no |
| `router.get("/", handler)`, where Express made `router` | no, unless `handler` comes from the file |

A function's body isn't in the hash when the function is passed. Finding out what runs there goes to the function itself, so that result depends on `book.ts` directly. The same is true of any value that suss read in the caller. The hashes are for a caller that gave a result nothing to read, or that wasn't there.

The second hash, `passesOn`, has what matters to a file that imports `book.ts` and not to `send.ts` itself: a type made from one of its types, or a name exported again. It's only compared when some file imports `book.ts`, or when every file can use what it declares, as with a `globals.d.ts`. A type tells suss which class a value is, so the statements that use a value with an imported type go into the first hash. A name used only as a type calls nothing. The exception is a decorated class's constructor, since NestJS reads those types to decide what to pass in.

## Which files' callers changed

`changedCallers.ts` compares the hashes of each edited file. When the one for `send.ts` moved, or the cache has none for the edited file, the callers of `send.ts` changed.

A new caller can also get to a function whose file it doesn't import:

```ts
import { shop } from "./shop";
shop.orders.load("1");
```

`load` is in `orders.ts`, and `shop.ts` exports a table with it. So each entry also says whether a file that imports `shop.ts` can get something of `orders.ts` from it. If it can, the callers of `orders.ts` changed too, and so on from there. A file can also return what a function in another file gave it, which counts the same way. `"/orders/" + trim(id)` doesn't, since a string can't lead to a function.

## What it doesn't cover

- **A JavaScript file with types in JSDoc comments.** Any comment can change what a name is there, so the hash covers the whole file. So does the one for a file that `/// <reference path>` brings in, and every one in a file that calls `createRequire`.
- **Barrels.** `bootstrap/passedOn.ts` handles a file that starts to export something from another place.
- **Another call that gets the same object.** In `fill(options); return send(options)`, `fill` could write to `options`, and the hash for `send.ts` doesn't have that call. With it, an edit to any call that gets `options` would count for all of them. A result that read `options` depends on `book.ts` directly, so it goes stale anyway.
- **Who decides what a caller is.** The rules in `facts/` do. A hash only has to change whenever their answer could, and changing too often costs time without making a result wrong.

## When a rule reads something new

Nothing here reads the rules, so a new rule could follow a value that no hash covers. Two checks in `tools/differential` look for that.

- `randomEdits.mjs` makes random edits to small programs and compares a run that uses the cache with one that doesn't. It finds what the rules get wrong today.
- `randomFactEdits.mjs` makes the same edits and compares the facts that lead from an import with what the cache notices. It counts a fact whether or not a rule uses it yet, so it can fail before any rule does.

`npm test` runs a few edits of each. When the second one fails, add what it prints to the hash. If the hash is right to leave it out, say why in the `LEFT_OUT` table of `factsAgainstHash.test.ts`. A new fact with two columns or more also needs a direction in `factDirections.ts`, which says which of its values is made from the others.
