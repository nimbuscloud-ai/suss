/** Reads a small Next.js app and says what each path of one of its units ends in. */

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { nextjsFramework } from "../index.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

const NEXT = {
  "node_modules/next/package.json": `{ "name": "next", "version": "16.0.0" }`,
  "node_modules/next/navigation.d.ts": `
    export declare function redirect(url: string, type?: string): never;
    export declare function permanentRedirect(url: string, type?: string): never;
    export declare function notFound(): never;
    export declare function forbidden(): never;
    export declare function unauthorized(): never;
  `,
  "lib/store.ts": `
    export declare function find(id: string): Promise<{ id: string } | null>;
    export declare function role(request: Request): string;
  `,
};

export async function extract(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries({ ...NEXT, ...files })) {
    project.createSourceFile(file, text);
  }
  return createTypeScriptAdapter({
    project,
    frameworks: [nextjsFramework()],
  }).extractAll();
}

/** What each path of one unit ends in, and whether suss is in doubt about it. */
export async function outcomesOf(
  name: string,
  files: Record<string, string>,
): Promise<string[]> {
  const unit = (await extract(files)).find((one) => one.identity.name === name);
  return (unit?.transitions ?? []).map(outcome);
}

export function outcome({ output, confidence }: Transition): string {
  const doubt = confidence?.level === "low" ? " in doubt" : "";
  if (output.type === "response") {
    const status = output.statusCode;
    return `${status?.type === "literal" ? status.value : "unread"}${doubt}`;
  }
  return output.type === "throw"
    ? `throw ${output.exceptionType}${doubt}`
    : `${output.type}${doubt}`;
}
