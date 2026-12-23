const FRAGMENT_DEFINITION = /\bfragment\s+\w+\s+on\b/;

/** Whether a file's text could define a GraphQL fragment, which spares parsing every file that never says so. */
export function couldDefineFragment(text: string): boolean {
  return FRAGMENT_DEFINITION.test(text);
}
