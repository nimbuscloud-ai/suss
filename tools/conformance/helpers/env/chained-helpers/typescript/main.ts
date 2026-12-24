function rawSetting(name: string): string | undefined {
  return process.env[name];
}

function appSetting(key: string): string | undefined {
  return rawSetting(`APP_${key}`);
}

export function region(): string | undefined {
  return appSetting("REGION");
}

export function bucket(): string | undefined {
  return appSetting("BUCKET");
}
