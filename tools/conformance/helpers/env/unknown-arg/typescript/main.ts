function setting(name: string): string | undefined {
  return process.env[name];
}

export function region(): string | undefined {
  return setting("REGION");
}

export function dynamicSetting(name: string): string | undefined {
  return setting(name);
}
