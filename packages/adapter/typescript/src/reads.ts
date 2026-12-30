/**
 * What a piece of work read, so the cache knows when to do it again.
 *
 * An answer is kept with what it was read from, and whatever uses the
 * answer depends on all of it. Answers use one another thousands of times
 * in a run, and some were read from hundreds of files. So using an answer
 * adds a pointer to its reads and copies nothing, and `files` follows the
 * pointers.
 */

export class Reads {
  private readonly parts: (string | Reads)[] = [];
  private threw = false;

  /** Whether a pack's hook threw along the way, which keeps a later run from serving the result. */
  get hookThrew(): boolean {
    return this.threw;
  }

  /** Adds a file, or one of the other things a result can depend on. */
  file(filePath: string): void {
    this.parts.push(filePath);
  }

  hookThrow(): void {
    this.threw = true;
  }

  /** Adds everything that something kept was read from. */
  again(kept: Reads): void {
    this.threw ||= kept.threw;
    const first = kept.parts[0];
    if (first !== undefined) {
      this.parts.push(kept.parts.length === 1 ? first : kept);
    }
  }

  /** Every file read, each of them once. */
  files(): Set<string> {
    const files = new Set<string>();
    const followed = new Set<Reads>([this]);
    // The loop also reaches what is added to the set on the way.
    for (const { parts } of followed) {
      for (const part of parts) {
        if (typeof part === "string") {
          files.add(part);
        } else {
          followed.add(part);
        }
      }
    }
    return files;
  }
}

class ImmutableEmptyReads extends Reads {
  override file(_filePath: string): void {
    throw new Error("NO_READS cannot be modified");
  }

  override hookThrow(): void {
    throw new Error("NO_READS cannot be modified");
  }

  override again(_kept: Reads): void {
    throw new Error("NO_READS cannot be modified");
  }
}

/** Shared immutable empty reads used when no caller is collecting file dependencies. */
const noReads: Reads = new ImmutableEmptyReads();
Object.freeze(noReads);
export const NO_READS: Reads = noReads;
