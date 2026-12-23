import { SECOND } from "../../program.js";

import type { CallUse, Parts, Use } from "../../parts.js";

const USERS = "users";

/** Sends an error with this status on a response. */
export type SendError = (response: string, status: string) => string;

function isRoute(use: Use): use is CallUse {
  return use.kind === "call" && use.takes === "handler";
}

function usersRoute(route: CallUse): CallUse {
  return {
    ...route,
    takes: USERS,
    args: (users) => route.args(users)?.replace("/items", "/users") ?? null,
  };
}

/**
 * The parts with a second route, for the rewrite with two callers. It's
 * the first one at another path, and it sends 404 where the first one
 * sends 400.
 */
export function withSecondRoute(parts: Parts, send: SendError): Parts {
  const { response, handler } = parts.objects;
  if (response?.kind !== "given" || handler?.kind !== "function") {
    throw new Error("The program has no handler that is passed a response.");
  }

  const { func } = handler;
  return {
    ...parts,
    second: {
      of: "response",
      object: {
        ...response,
        usage: {
          inside: USERS,
          use: (ref) => send(ref, "404"),
          gives: response.usage.gives,
        },
      },
      shared: {
        parameter: { name: "status", type: "number" },
        use: send,
        values: ["400", "404"],
      },
      fixed: {
        [USERS]: {
          ...handler,
          name: USERS,
          func: {
            ...func,
            body: ({ ref, use }) =>
              func.body({ ref, use: { ...use, response: use[SECOND] ?? "" } }),
          },
        },
      },
      uses: parts.uses.flatMap((use): Use[] =>
        isRoute(use) ? [use, usersRoute(use)] : [use],
      ),
    },
  };
}
