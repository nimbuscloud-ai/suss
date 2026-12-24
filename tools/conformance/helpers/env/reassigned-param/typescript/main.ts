function setting(name: string): string | undefined {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this case is for
  name = `APP_${name}`;
  return process.env[name];
}

export function region(): string | undefined {
  return setting("REGION");
}

export function bucket(): string | undefined {
  return setting("BUCKET");
}
