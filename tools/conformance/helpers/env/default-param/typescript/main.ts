function setting(name = "REGION"): string | undefined {
  return process.env[name];
}

export function defaultRegion(): string | undefined {
  return setting();
}

export function bucket(): string | undefined {
  return setting("BUCKET");
}
