const BASE = "http://127.0.0.1:18765";

function load(path: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this case is for
  path = `/api${path}`;
  return fetch(`${BASE}${path}`);
}

export function orders() {
  return load("/orders");
}

export function users() {
  return load("/users");
}
