const BASE = "http://127.0.0.1:18765";

const createLoad = (path: string) => () => fetch(`${BASE}${path}`);

export const orders = createLoad("/orders");

export const users = createLoad("/users");
