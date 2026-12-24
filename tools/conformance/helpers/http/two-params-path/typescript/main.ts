const BASE = "http://127.0.0.1:18765";

function load(resource: string, id: string) {
  return fetch(`${BASE}/${resource}/${id}`);
}

export function order() {
  return load("orders", "42");
}

export function user() {
  return load("users", "7");
}
