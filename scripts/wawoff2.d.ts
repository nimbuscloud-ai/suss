// @types/wawoff2 describes version 1, and the scripts use version 2.
declare module "wawoff2" {
  export function decompress(woff2: Uint8Array): Promise<Uint8Array>;
}
