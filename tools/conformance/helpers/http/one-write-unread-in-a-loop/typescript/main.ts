const BASE = "http://127.0.0.1:18765";

export function orders(given: readonly string[] = []) {
  let path = "/orders";
  for (const next of given) {
    path = next;
  }
  return fetch(`${BASE}${path}`);
}
