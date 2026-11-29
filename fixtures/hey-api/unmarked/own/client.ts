/**
 * A project's own client factory that happens to share the generator's
 * export name. Nothing the generator writes is beside it, so its calls
 * are not the generated client's.
 */

export const createClient = () => ({
  get: (options: { url: string }) => options.url,
});
