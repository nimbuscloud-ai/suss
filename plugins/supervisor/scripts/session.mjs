/**
 * The session record: everything the hooks and the worker share for one
 * Claude Code session, kept in `.suss/session/<session id>/` under the
 * project. The README lists the files in it.
 *
 * Hooks are short-lived processes and the worker outlives them, so they
 * talk only through these files. A file another process may read while
 * it is being written goes to a temporary name first and is renamed
 * into place.
 */

import fs from "node:fs";
import path from "node:path";

/** @typedef {import("./types.js").EditRequest} EditRequest */
/** @typedef {import("./types.js").EditResult} EditResult */
/** @typedef {import("./types.js").GitAnswer} GitAnswer */
/** @typedef {import("./types.js").SnapshotMeta} SnapshotMeta */
/** @typedef {import("./types.js").StopRecord} StopRecord */
/** @typedef {"baseline" | "current" | "next"} Snapshot */

export class Session {
  /**
   * @param {string} projectDir
   * @param {string} sessionId
   */
  constructor(projectDir, sessionId) {
    this.projectDir = projectDir;
    this.id = sessionId;
    this.dir = path.join(
      projectDir,
      ".suss",
      "session",
      sessionId.replace(/[^\w.-]/g, "_"),
    );
  }

  /** @param {string} name */
  file(name) {
    return path.join(this.dir, name);
  }

  exists() {
    return fs.existsSync(this.dir);
  }

  /** Creates the record, and keeps `.suss/session` out of version control. */
  create() {
    fs.mkdirSync(path.join(this.dir, "state"), { recursive: true });
    const ignore = path.join(path.dirname(this.dir), ".gitignore");
    if (!fs.existsSync(ignore)) {
      fs.writeFileSync(ignore, "*\n");
    }
  }

  /** @param {string} prompt */
  appendPrompt(prompt) {
    appendLine(this.file("prompts.jsonl"), {
      at: new Date().toISOString(),
      prompt,
    });
  }

  /**
   * Queues an edit and returns its place in the queue. The worker has
   * read the edit once `processed()` reaches that number.
   *
   * @param {Omit<EditRequest, "at">} request
   */
  appendEdit(request) {
    appendLine(this.file("edits.jsonl"), {
      at: new Date().toISOString(),
      ...request,
    });
    return this.editCount();
  }

  editCount() {
    return readLines(this.file("edits.jsonl")).length;
  }

  /**
   * When the edit at this place in the queue was queued, in milliseconds.
   * The hook queues an edit after the tool wrote the file, so a read that
   * starts later sees the write. Undefined when the line has no time.
   *
   * @param {number} position
   * @returns {number | undefined}
   */
  editQueuedAt(position) {
    const line = readLines(this.file("edits.jsonl"))[position - 1];
    try {
      const at = Date.parse(JSON.parse(line ?? "null")?.at);
      return Number.isNaN(at) ? undefined : at;
    } catch {
      return undefined;
    }
  }

  processed() {
    return readJson(this.file("progress.json"), { processed: 0 }).processed;
  }

  /** @param {number} count */
  setProcessed(count) {
    writeJson(this.file("progress.json"), { processed: count });
  }

  /** Whether the worker has anything left to do. */
  hasWork() {
    if (this.ended() || this.disabledReason() !== null) {
      return false;
    }
    return !this.hasSnapshot("baseline") || this.processed() < this.editCount();
  }

  /** @param {Snapshot} name */
  snapshotDir(name) {
    return path.join(this.dir, "state", name);
  }

  /** @param {Snapshot} name */
  hasSnapshot(name) {
    return fs.existsSync(this.metaFile(name));
  }

  /**
   * @param {Snapshot} name
   * @returns {SnapshotMeta | null}
   */
  snapshotMeta(name) {
    return readJson(this.metaFile(name), null);
  }

  /**
   * The summary files in a snapshot, sorted by name. The notes beside them
   * are left out, because a note comes and goes with what a read missed.
   *
   * @param {Snapshot} name
   */
  snapshotFiles(name) {
    const dir = this.snapshotDir(name);
    if (!fs.existsSync(dir)) {
      return [];
    }
    return fs
      .readdirSync(dir)
      .filter(
        (file) => file.endsWith(".json") && !file.endsWith(".incomplete.json"),
      )
      .sort();
  }

  /** An empty `next` snapshot for the worker to extract into. */
  freshNext() {
    const dir = this.snapshotDir("next");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Makes `from` the new `to`. The metadata is written last, so a reader
   * that finds it also finds the summaries.
   *
   * @param {Snapshot} from
   * @param {Snapshot} to
   * @param {SnapshotMeta} meta
   * @param {{ copy?: boolean }} [options]
   */
  promote(from, to, meta, options = {}) {
    const target = this.snapshotDir(to);
    fs.rmSync(this.metaFile(to), { force: true });
    fs.rmSync(target, { recursive: true, force: true });
    if (options.copy === true) {
      fs.cpSync(this.snapshotDir(from), target, { recursive: true });
    } else {
      fs.renameSync(this.snapshotDir(from), target);
    }
    writeJson(this.metaFile(to), meta);
  }

  /** @param {EditResult} result */
  writeResult(result) {
    fs.mkdirSync(this.file("results"), { recursive: true });
    const name = `${String(result.covers).padStart(6, "0")}.json`;
    writeJson(path.join(this.file("results"), name), result);
  }

  /**
   * Takes every waiting answer, oldest first. Each is moved to
   * `delivered/` before it is read, so two hooks running at once never
   * deliver the same answer twice.
   *
   * @returns {EditResult[]}
   */
  claimResults() {
    const waiting = this.file("results");
    if (!fs.existsSync(waiting)) {
      return [];
    }
    fs.mkdirSync(this.file("delivered"), { recursive: true });
    /** @type {EditResult[]} */
    const claimed = [];
    for (const name of fs.readdirSync(waiting).sort()) {
      const target = path.join(this.file("delivered"), name);
      if (!name.endsWith(".json") || !moved(path.join(waiting, name), target)) {
        continue;
      }

      const result = readJson(target, null);
      if (result !== null) {
        claimed.push(result);
      }
    }
    return claimed;
  }

  /** Where the agent writes the change list for the current request. */
  intentFile() {
    return this.file("intent.yaml");
  }

  hasIntent() {
    return fs.existsSync(this.intentFile());
  }

  /**
   * Whether a path is inside this record, such as the change list. An
   * edit there changes no code, so there is nothing to read again.
   *
   * @param {string} file
   */
  contains(file) {
    const relative = path.relative(this.dir, path.resolve(file));
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  /**
   * Moves the change list into `intents/` once a stop passes, so the next
   * request starts with none.
   */
  archiveIntent() {
    if (!this.hasIntent()) {
      return;
    }
    fs.mkdirSync(this.file("intents"), { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}.yaml`;
    fs.renameSync(this.intentFile(), path.join(this.file("intents"), name));
  }

  /**
   * The change list for the current request, or else the one the last
   * passing stop filed away. Null when the session has neither.
   *
   * @returns {string | null}
   */
  latestIntentFile() {
    if (this.hasIntent()) {
      return this.intentFile();
    }
    const filed = this.file("intents");
    if (!fs.existsSync(filed)) {
      return null;
    }
    // The file names are timestamps, so the last in order is the newest.
    const newest = fs
      .readdirSync(filed)
      .filter((name) => name.endsWith(".yaml"))
      .sort()
      .at(-1);
    return newest === undefined ? null : path.join(filed, newest);
  }

  /**
   * Marks this session as the one a slash command acts on. A command is
   * not always told the session id, so it reads this instead.
   */
  markCurrent() {
    writeJson(currentFile(this.projectDir), {
      session: this.id,
      at: new Date().toISOString(),
    });
  }

  /** Takes the mark away, unless another session has taken it since. */
  clearCurrent() {
    const file = currentFile(this.projectDir);
    if (readJson(file, { session: null }).session === this.id) {
      fs.rmSync(file, { force: true });
    }
  }

  /** @returns {StopRecord} */
  stopRecord() {
    return {
      blocked: [],
      runReported: [],
      intentBlocked: [],
      ...readJson(this.file("stops.json"), {}),
    };
  }

  /** @param {StopRecord} record */
  setStopRecord(record) {
    writeJson(this.file("stops.json"), record);
  }

  /** @param {Record<string, unknown>} entry */
  appendReport(entry) {
    appendLine(this.file("reports.jsonl"), {
      at: new Date().toISOString(),
      ...entry,
    });
  }

  /** @returns {string | null} */
  disabledReason() {
    return readJson(this.file("disabled.json"), { reason: null }).reason;
  }

  /** @param {string} reason */
  disable(reason) {
    writeJson(this.file("disabled.json"), { reason });
  }

  toldDisabled() {
    return readJson(this.file("disabled.json"), { told: false }).told === true;
  }

  markToldDisabled() {
    writeJson(this.file("disabled.json"), {
      reason: this.disabledReason(),
      told: true,
    });
  }

  /**
   * What git said about the project's suss, kept so that not every edit
   * asks git again.
   *
   * @returns {GitAnswer | null}
   */
  gitAnswer() {
    return readJson(this.file("git.json"), null);
  }

  /** @param {GitAnswer} answer */
  setGitAnswer(answer) {
    writeJson(this.file("git.json"), answer);
  }

  /**
   * Keeps the line that says why the plugin leaves the project's suss
   * out, for the next hook that ends to tell the developer.
   *
   * @param {string} line
   */
  setLeftOut(line) {
    const file = this.file("leftOut.json");
    if (!fs.existsSync(file)) {
      writeJson(file, { line, told: false });
    }
  }

  /**
   * That line the first time, and null after that.
   *
   * @returns {string | null}
   */
  takeLeftOut() {
    const file = this.file("leftOut.json");
    const { line, told } = readJson(file, { line: null, told: true });
    if (told === true) {
      return null;
    }
    writeJson(file, { line, told: true });
    return line;
  }

  ended() {
    return fs.existsSync(this.file("ended"));
  }

  /** A resumed session starts over from a fresh baseline. */
  reopen() {
    fs.rmSync(this.file("ended"), { force: true });
  }

  /**
   * Marks the session over and drops the snapshots, which are most of
   * the record's size. Prompts, the queue and the reports stay.
   */
  end() {
    fs.writeFileSync(this.file("ended"), new Date().toISOString());
    fs.rmSync(path.join(this.dir, "state"), { recursive: true, force: true });
  }

  /** @param {string} line */
  log(line) {
    fs.appendFileSync(
      this.file("worker.log"),
      `${new Date().toISOString()} ${line}\n`,
    );
  }

  /** @param {Snapshot} name */
  metaFile(name) {
    return path.join(this.dir, "state", `${name}.json`);
  }
}

/** @param {string} projectDir */
function currentFile(projectDir) {
  return path.join(projectDir, ".suss", "session", "current.json");
}

/**
 * Whether the hooks have no folder of their own for the record. git can
 * check out `.suss` or `.suss/session` as a link that leads out of the
 * repository, and the record's files are replaced and deleted. When the
 * system won't let the hooks look, there could be such a link.
 *
 * @param {string} projectDir
 */
export function recordOutOfReach(projectDir) {
  const own = path.join(projectDir, ".suss");
  return [own, path.join(own, "session")].some((folder) =>
    unlessRefused(
      () =>
        fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink() ===
          true && !leadsInto(folder, repositoryAround(projectDir)),
      true,
    ),
  );
}

/**
 * Git's own folder doesn't count as a part of the repository here.
 *
 * @param {string} link
 * @param {string} folder
 */
function leadsInto(link, folder) {
  return unlessRefused(() => {
    const relative = path.relative(folder, fs.realpathSync(link));
    const inGit = relative.toLowerCase().split(path.sep).includes(".git");
    return !inGit && !relative.startsWith("..") && !path.isAbsolute(relative);
  }, false);
}

const MACHINE_RAN_OUT = new Set(["EMFILE", "ENFILE", "ENOMEM", "EAGAIN"]);

/**
 * What `look` finds, or `otherwise` when the system won't say. An error
 * about the machine ends the hook, since it says nothing about the folder.
 *
 * @param {() => boolean} look
 * @param {boolean} otherwise
 */
function unlessRefused(look, otherwise) {
  try {
    return look();
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === undefined || MACHINE_RAN_OUT.has(code)) {
      throw error;
    }
    return otherwise;
  }
}

/**
 * The repository the project is in, or the project itself outside git.
 *
 * @param {string} projectDir
 */
function repositoryAround(projectDir) {
  const project = fs.realpathSync(projectDir);
  return repositoryAbove(project) ?? project;
}

/**
 * The nearest folder at or above this one with a `.git`, or null.
 *
 * @param {string} folder
 * @returns {string | null}
 */
export function repositoryAbove(folder) {
  return (
    foldersUp(folder).find((dir) => fs.existsSync(path.join(dir, ".git"))) ??
    null
  );
}

/**
 * This folder and every one above it, nearest first.
 *
 * @param {string} start
 */
export function foldersUp(start) {
  const dirs = [start];
  let dir = start;
  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
    dirs.push(dir);
  }
  return dirs;
}

/**
 * The session a slash command acts on: the id it passed, when that
 * session has a record, or else the one a hook last marked as current.
 * An id still reading `${...}` was never filled in, and is ignored.
 *
 * @param {string} projectDir
 * @param {string | undefined} named
 * @returns {Session | null}
 */
export function currentSession(projectDir, named) {
  if (recordOutOfReach(projectDir)) {
    return null;
  }
  if (named !== undefined && named !== "" && !named.includes("${")) {
    const session = new Session(projectDir, named);
    if (session.exists()) {
      return session;
    }
  }
  const marked = readJson(currentFile(projectDir), { session: null }).session;
  return typeof marked === "string" ? new Session(projectDir, marked) : null;
}

/**
 * @param {string} from
 * @param {string} to
 */
function moved(from, to) {
  try {
    fs.renameSync(from, to);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} file
 * @param {unknown} value
 */
function appendLine(file, value) {
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`);
}

/** @param {string} file */
function readLines(file) {
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0);
}

/**
 * @template T
 * @param {string} file
 * @param {T} fallback
 * @returns {T}
 */
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * @param {string} file
 * @param {unknown} value
 */
export function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, file);
}
