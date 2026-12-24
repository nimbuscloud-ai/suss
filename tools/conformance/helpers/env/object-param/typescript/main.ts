interface SettingOptions {
  readonly name: string;
}

function setting(options: SettingOptions): string | undefined {
  return process.env[options.name];
}

export function region(): string | undefined {
  return setting({ name: "REGION" });
}

export function bucket(): string | undefined {
  return setting({ name: "BUCKET" });
}
