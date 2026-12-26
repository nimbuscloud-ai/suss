/**
 * The adapter's part of the cache key. The stamp hashes the built code, so
 * `ADAPTER_VERSION` only has to go up for a change that hash doesn't see,
 * such as a new grammar file.
 */

import { createAdapterStamp } from "@suss/extractor";

export const ADAPTER_VERSION = "0.1.0";

export const adapterStamp = createAdapterStamp({
  moduleUrl: import.meta.url,
  version: ADAPTER_VERSION,
});
