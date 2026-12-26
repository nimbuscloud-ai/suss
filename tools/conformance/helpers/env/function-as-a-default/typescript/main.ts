function plain(name: string): string | undefined {
  return process.env[name];
}

function prefixed(name: string): string | undefined {
  return process.env[`APP_${name}`];
}

function withDefault(
  name: string,
  fn: (value: string) => string | undefined = plain,
): string | undefined {
  return fn(name);
}

export function region(): string | undefined {
  return withDefault("REGION");
}

export function bucket(): string | undefined {
  return withDefault("BUCKET", prefixed);
}
