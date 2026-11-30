/**
 * The request function the older generator writes. It builds the URL
 * from the config's base and the options' path template, so the path is
 * read where the SDK states it.
 */

import type { ApiRequestOptions } from "./ApiRequestOptions";
import type { OpenAPIConfig } from "./OpenAPI";

const urlOf = (config: OpenAPIConfig, options: ApiRequestOptions): string => {
  let path = options.url;
  for (const [name, value] of Object.entries(options.path ?? {})) {
    path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  }
  return `${config.BASE}${path}`;
};

export const request = async <T>(
  config: OpenAPIConfig,
  options: ApiRequestOptions,
): Promise<T> => {
  const response = await fetch(urlOf(config, options), {
    method: options.method,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    throw new Error(options.errors?.[response.status] ?? "Request failed");
  }
  return (await response.json()) as T;
};
