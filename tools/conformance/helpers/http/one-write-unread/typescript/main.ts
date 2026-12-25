const BASE = "http://127.0.0.1:18765";

export function orders(given?: string) {
  let path = "/orders";
  if (given) {
    path = given;
  }
  return fetch(`${BASE}${path}`);
}
