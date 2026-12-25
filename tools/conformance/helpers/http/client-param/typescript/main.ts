const BASE = "http://127.0.0.1:18765";

const client = { get: (path: string) => fetch(`${BASE}${path}`) };

function load(api: typeof client, path: string) {
  return api.get(path);
}

export function orders() {
  return load(client, "/orders");
}

export function users() {
  return load(client, "/users");
}
