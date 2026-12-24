function setting(service: string, key: string): string | undefined {
  return process.env[`${service}_${key}`];
}

export function ordersHost(): string | undefined {
  return setting("ORDERS", "HOST");
}

export function usersPort(): string | undefined {
  return setting("USERS", "PORT");
}
