/** A React component, and the hooks and stores a component reads through. */

import webFetchPack from "@suss/packs/fetch";
import reactFramework from "@suss/packs/react";
import reactQueryFramework from "@suss/packs/react-query";
import zustandFramework from "@suss/packs/zustand";

import { typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { CALL_READERS, typescriptReader } from "../readers.js";
import { comparedAsUnits } from "../units.js";
import { callSeed } from "./call.js";

import type { Language } from "../language.js";
import type { ProgramSeed } from "../seed.js";

const tsx: Language = {
  ...typescript,
  path: (module) => typescript.path(module).replace(/ts$/, "tsx"),
};

const REACT_TYPES = `
export declare function useEffect(effect: () => void, items?: readonly unknown[]): void;
export type FC<P> = (props: P) => JSX.Element;
declare global {
  namespace JSX {
    interface Element { type: unknown; }
    interface IntrinsicElements { [name: string]: any; }
  }
}
`;

const PROPS = "{ id: string }";

const reactSeed: ProgramSeed = {
  pack: "react",
  read: typescriptReader(() => [reactFramework(), webFetchPack()]),
  ...comparedAsUnits("component", "handler"),
  parts: {
    language: tsx,
    library: packageFiles("react", REACT_TYPES),
    main: "OrderRow",
    order: ["handler"],
    objects: {
      handler: {
        kind: "function",
        name: "Row",
        imports: [{ from: "react", names: ["useEffect"] }],
        type: `FC<${PROPS}>`,
        typeImports: [{ from: "react", names: ["FC"], typeOnly: true }],
        func: {
          parameters: [{ name: "props", type: PROPS }],
          body: ({ ref, use }) => `${use.hook};
if (!${use.props}) {
  return null;
}
return <button onClick={${ref.callback}}>Cancel</button>;`,
        },
        wrapped: `const Other = other;\nreturn (props: ${PROPS}) => <Other {...props} />;`,
      },
      props: {
        kind: "given",
        ref: "props",
        name: "row",
        type: PROPS,
        usage: {
          inside: "handler",
          use: (props) => `${props}.id`,
          gives: "a value",
        },
      },
      callback: {
        kind: "made",
        madeIn: "handler",
        name: "cancel",
        value: `() => {\n  void fetch("/orders", { method: "DELETE" });\n}`,
        imports: [],
        type: "() => void",
        isPassedOn: true,
      },
      hook: {
        kind: "made",
        madeIn: "handler",
        name: "effect",
        value: "useEffect",
        imports: [{ from: "react", names: ["useEffect"] }],
        type: "typeof useEffect",
        typeImports: [{ from: "react", names: ["useEffect"], typeOnly: true }],
        usage: {
          inside: "handler",
          use: (effect) =>
            `${effect}(() => {\n  void fetch("/views", { method: "POST" });\n}, [])`,
          gives: "nothing",
        },
      },
    },
    uses: [{ kind: "export", object: "handler", as: "OrderRow" }],
  },
};

const reactQuerySeed = callSeed({
  pack: "react-query",
  language: typescript,
  read: CALL_READERS.typescript(() => reactQueryFramework()),
  library: packageFiles(
    "@tanstack/react-query",
    "export declare function useQuery(options: { queryKey: unknown[]; queryFn: () => Promise<unknown> }): { data: unknown };",
  ),
  object: {
    name: "query",
    value: "useQuery",
    imports: [{ from: "@tanstack/react-query", names: ["useQuery"] }],
    type: "typeof useQuery",
    typeImports: [
      { from: "@tanstack/react-query", names: ["useQuery"], typeOnly: true },
    ],
    isWrittenInTheCall: true,
  },
  call: (query) =>
    `${query}({ queryKey: ["order", id], queryFn: async () => id })`,
});

const zustandSeed = callSeed({
  pack: "zustand",
  language: typescript,
  read: CALL_READERS.typescript(() => zustandFramework()),
  library: packageFiles(
    "zustand",
    `
export interface StoreApi<T> { getState(): T; setState(partial: Partial<T>): void; }
export declare function create<T>(init: () => T): StoreApi<T>;
`,
  ),
  object: {
    name: "useCart",
    value: `create(() => ({ last: "" }))`,
    imports: [{ from: "zustand", names: ["create"] }],
    type: "StoreApi<{ last: string }>",
    typeImports: [{ from: "zustand", names: ["StoreApi"], typeOnly: true }],
  },
  call: (cart) => `${cart}.setState({ last: id })`,
  method: {
    name: "setState",
    use: (set) => `${set}({ last: id })`,
    isFree: true,
  },
});

export const BROWSER_SEEDS = [reactSeed, reactQuerySeed, zustandSeed];
