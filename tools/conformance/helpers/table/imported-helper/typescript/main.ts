import { loadRow } from "./helper.js";

export async function orders(): Promise<void> {
  await loadRow("orders");
}

export async function users(): Promise<void> {
  await loadRow("users");
}
