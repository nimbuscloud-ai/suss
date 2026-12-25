const BASE = "http://127.0.0.1:18765";

export function orders(ready: boolean) {
  let url: string | null = null;
  if (ready) {
    url = `${BASE}/orders`;
  }
  if (url) {
    return fetch(url);
  }
  return undefined;
}
