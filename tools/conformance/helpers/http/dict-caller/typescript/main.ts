const BASE = "http://127.0.0.1:18765";

type Action = (path: string) => Promise<Response> | null;

function load(path: string) {
  return fetch(`${BASE}${path}`);
}

function skip(_path: string) {
  return null;
}

const actions: Record<string, Action> = { load, skip };

export function orders() {
  return load("/orders");
}

export function users(action: string) {
  return actions[action]("/users");
}
