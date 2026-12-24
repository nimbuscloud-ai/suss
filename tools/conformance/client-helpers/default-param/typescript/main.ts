const BASE = "http://127.0.0.1:18765";

function load(path = "/items") {
  return fetch(`${BASE}${path}`);
}

export function defaultItems() {
  return load();
}

export function orders() {
  return load("/orders");
}
