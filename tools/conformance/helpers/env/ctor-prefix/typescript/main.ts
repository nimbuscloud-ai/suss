class EnvConfig {
  constructor(private readonly prefix: string) {}

  setting(key: string): string | undefined {
    return process.env[`${this.prefix}${key}`];
  }
}

const config = new EnvConfig("APP_");

export function region(): string | undefined {
  return config.setting("REGION");
}

export function bucket(): string | undefined {
  return config.setting("BUCKET");
}
