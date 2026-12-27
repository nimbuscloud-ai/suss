const settings = new Proxy({} as Record<string, string | undefined>, {
  get(_target, name: string) {
    return process.env[name];
  },
});

const appSettings = new Proxy({} as Record<string, string | undefined>, {
  get(_target, name: string) {
    return process.env[`APP_${name}`];
  },
});

export function region(): string | undefined {
  return settings["REGION"];
}

export function bucket(): string | undefined {
  return appSettings["BUCKET"];
}
