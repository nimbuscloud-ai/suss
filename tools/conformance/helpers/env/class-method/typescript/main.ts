class EnvConfig {
  setting(name: string): string | undefined {
    return process.env[name];
  }
}

const config = new EnvConfig();

export function region(): string | undefined {
  return config.setting("REGION");
}

export function bucket(): string | undefined {
  return config.setting("BUCKET");
}
