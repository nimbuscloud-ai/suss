import { publish } from "./helper.js";

export async function orders(): Promise<void> {
  await publish("orders");
}

export async function users(): Promise<void> {
  await publish("users");
}
