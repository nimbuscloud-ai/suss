/** A node of a tree that a parser made, with the tree it's in. */
interface InTree {
  readonly tree: object;
}

/**
 * The bodies of each file of a project, which every reader of the file
 * shares for as long as its tree is kept.
 */
export class BodiesByTree<Root extends InTree, Bodies> {
  private readonly known = new WeakMap<
    object,
    { readonly bodies: Bodies; readonly path: string }
  >();

  constructor(private readonly make: (path: string, root: Root) => Bodies) {}

  /**
   * The path is only in the keys of the bodies, so a caller that doesn't use
   * any key may leave it out.
   */
  of(root: Root, path?: string): Bodies {
    const known = this.known.get(root.tree);
    if (known !== undefined && (path === undefined || path === known.path)) {
      return known.bodies;
    }
    const bodies = this.make(path ?? "", root);
    this.known.set(root.tree, { bodies, path: path ?? "" });
    return bodies;
  }
}
