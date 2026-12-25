import { publish } from "./helper.js";

export async function orders() {
  return publish("orders");
}

export async function users() {
  return publish("users");
}
