import { AsyncLocalStorage } from "node:async_hooks";

const context = new AsyncLocalStorage<string>();

function setting(name: string): string | undefined {
  return process.env[name];
}

export function region(): string | undefined {
  return setting("REGION");
}

export function bucket(): string | undefined {
  return context.run("request-1", setting, "BUCKET");
}
