import { load } from "./helper.js";

export function orders() {
  return load("/orders");
}

export function users() {
  return load("/users");
}
