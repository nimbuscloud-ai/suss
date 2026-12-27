import { Node } from "ts-morph";

import { returnsSecret, secretsUnder, withSecrets } from "@suss/behavioral-ir";

/** A type or a reference as a summary writes it, of which only a literal has a value. */
interface Written {
  readonly type: string;
  readonly value?: unknown;
}

/** What the source calls the value of an expression: `API_TOKEN`, the `token` of `settings.token`, or the function it calls. */
function nameRead(node: Node): string | null {
  if (Node.isIdentifier(node)) {
    return node.getText();
  }

  if (Node.isPropertyAccessExpression(node)) {
    return node.getName();
  }
  const called = Node.isCallExpression(node)
    ? nameRead(node.getExpression())
    : null;
  return called !== null && returnsSecret(called) ? called : null;
}

/** What an expression was read as. A text says that it's a secret when the expression has the name of one. */
export function readUnderName<Read extends Written | null>(
  node: Node,
  read: Read,
): Read {
  if (read?.type !== "literal" || typeof read.value !== "string") {
    return read;
  }

  const name = nameRead(node);
  return name === null
    ? read
    : withSecrets(read, secretsUnder(name, [read.value]));
}
