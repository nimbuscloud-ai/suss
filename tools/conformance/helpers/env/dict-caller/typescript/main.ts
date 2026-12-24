type Source = (name: string) => string | undefined;

function setting(name: string): string | undefined {
  return process.env[name];
}

function nothing(_name: string): string | undefined {
  return undefined;
}

const sources: Record<string, Source> = { setting, nothing };

export function region(): string | undefined {
  return setting("REGION");
}

export function bucket(source: string): string | undefined {
  return sources[source]("BUCKET");
}
