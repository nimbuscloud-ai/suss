export function region(ready: boolean): string | undefined {
  let name: string | null = null;
  if (ready) {
    name = "REGION";
  }
  if (name) {
    return process.env[name];
  }
  return undefined;
}
