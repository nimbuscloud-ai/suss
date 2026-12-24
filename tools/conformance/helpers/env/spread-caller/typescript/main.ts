function setting(name: string): string | undefined {
  return process.env[name];
}

export function region(): string | undefined {
  return setting("REGION");
}

export function bucket(): string | undefined {
  const args: [string] = ["BUCKET"];
  return setting(...args);
}
