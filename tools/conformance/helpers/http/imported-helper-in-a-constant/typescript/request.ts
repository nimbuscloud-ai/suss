const BASE = "http://127.0.0.1:18765";

export function request(path: string) {
  return fetch(`${BASE}${path}`);
}
