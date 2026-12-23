import type { PackDeclaration } from "@suss/ir-core";

/** What each pack declares about itself, by the specifier it's imported from. */
export declare const DECLARATIONS: Readonly<
  Record<string, PackDeclaration | undefined>
>;
