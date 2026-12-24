const BASE = "http://127.0.0.1:18765";

function load(path: string) {
  return fetch(`${BASE}${path}`);
}

export function loadItem(flag: boolean) {
  let path = "/invoices";
  if (flag) {
    path = "/orders";
  }
  return load(path);
}
