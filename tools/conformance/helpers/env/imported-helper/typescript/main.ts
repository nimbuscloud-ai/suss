import { setting } from "./helper.js";

export function region(): string | undefined {
  return setting("REGION");
}

export function bucket(): string | undefined {
  return setting("BUCKET");
}
