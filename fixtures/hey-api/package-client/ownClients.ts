/**
 * Clients the application makes itself: one with its base in the options
 * it passes straight to `createClient`, and one whose config states no
 * base at all.
 */

import { createClient, createConfig } from "@hey-api/client-fetch";

const archive = createClient({ baseUrl: "/archive" });

const plain = createClient(createConfig());

export function readArchive() {
  return archive.get({ url: "/volumes" });
}

export function ping() {
  return plain.head({ url: "/ping" });
}
