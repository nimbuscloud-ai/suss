import { AsyncLocalStorage } from "node:async_hooks";

const BASE = "http://127.0.0.1:18765";

const context = new AsyncLocalStorage<string>();

function load(path: string) {
  return fetch(`${BASE}${path}`);
}

export function orders() {
  return load("/orders");
}

export function users() {
  return context.run("request-1", load, "/users");
}
