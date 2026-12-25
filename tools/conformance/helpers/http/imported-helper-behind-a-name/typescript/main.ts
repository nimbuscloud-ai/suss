import { request } from "./request.js";

const api = { get: request };

export function orders() {
  return api.get("/orders");
}

export function users() {
  return api.get("/users");
}
