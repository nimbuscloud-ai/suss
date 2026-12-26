export function region(given?: string): string | undefined {
  let name = "REGION";
  if (given) {
    name = given;
  }
  return process.env[name];
}
