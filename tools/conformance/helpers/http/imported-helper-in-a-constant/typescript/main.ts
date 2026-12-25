import { request } from "./request.js";

const load = request;

export function orders() {
  return load("/orders");
}

export function users() {
  return load("/users");
}
