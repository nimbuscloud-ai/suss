function setting(name: string): string | undefined {
  return process.env[name];
}

export function loadSetting(isPrimary: boolean): string | undefined {
  let name = "REPLICA_URL";
  if (isPrimary) {
    name = "PRIMARY_URL";
  }
  return setting(name);
}
