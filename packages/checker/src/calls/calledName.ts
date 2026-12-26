/**
 * The name a call suss could not follow would have to use to be a call
 * into a given function. Neither side knows more than the name, so a
 * call matches every function whose own name ends the same way.
 */

/** The method a name ends in, which is what an unfollowed call would spell. */
export function methodName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

/**
 * The method a call as written runs: `close` for `pick(vip).close`, and
 * `readRow` for `store.readRow(id)`. Empty when the text doesn't end in a
 * name, as in `(vip ? sendGold : sendPlain)`.
 */
export function calledMethod(callee: string): string {
  const chain = outsideBrackets(callee)
    .replace(/\(\)|\{\}/g, "")
    .replace(/\s*[&?]?\.\s*/g, ".");
  const [head = ""] = chain.split(/\s/, 1);
  return head.slice(head.lastIndexOf(".") + 1);
}

const QUOTED_OR_CHARACTER = /(["'`])(?:\\.|(?!\1)[^\\])*\1|./gs;

/** The text with every pair of brackets and quotes emptied: `rows[i].map(f)` to `rows[].map()`. */
function outsideBrackets(text: string): string {
  let depth = 0;
  let outside = "";
  for (const [part] of text.matchAll(QUOTED_OR_CHARACTER)) {
    if (")]}".includes(part)) {
      depth -= 1;
    }

    if (depth === 0) {
      outside += part.length > 1 ? '""' : part;
    }

    if ("([{".includes(part)) {
      depth += 1;
    }
  }
  return outside;
}
