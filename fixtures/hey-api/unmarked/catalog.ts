import { createClient } from "./own/client";

const shelf = createClient();

export function readShelf() {
  return shelf.get({ url: "/shelves" });
}
