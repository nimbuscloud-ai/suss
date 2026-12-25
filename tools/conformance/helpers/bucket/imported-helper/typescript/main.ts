import { readObject } from "./helper.js";

export async function orders() {
  return readObject("orders-bucket");
}

export async function users() {
  return readObject("users-bucket");
}
