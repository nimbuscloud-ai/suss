/**
 * appsTogether.mjs: run a byte check's inputs several at a time.
 *
 * An app waits while the limit is reached, while its memory wouldn't fit
 * beside what is running, while another large app runs, or while another
 * input uses the same folder in a way that would disturb it. Memory comes
 * from an earlier run, and an app nobody has measured counts as large.
 */
import os from "node:os";

const GIGABYTE = 1024 ** 3;

/** An app this large never runs beside another one. */
export const LARGE_BYTES = 5 * GIGABYTE;

/** What an app nobody has measured is taken to need. */
export const UNMEASURED_BYTES = 8 * GIGABYTE;

/** Half the memory and a third of the cores, so other work on the machine has room. */
export function roomOn({
  memoryBytes = os.totalmem(),
  cores = os.cpus().length,
} = {}) {
  return {
    limit: Math.max(1, Math.floor(cores / 3)),
    memoryBytes: memoryBytes / 2,
  };
}

function needOf(app) {
  return app.peakBytes ?? UNMEASURED_BYTES;
}

/** Two inputs clash when they use the same folder and either one needs it to itself. */
function clash(app, other) {
  return app.folder === other.folder && (app.alone || other.alone);
}

function fitsBeside(app, running, room) {
  if (running.length === 0) {
    return true;
  }
  const used = running.reduce((sum, other) => sum + needOf(other), 0);
  const isSecondLarge =
    needOf(app) >= LARGE_BYTES &&
    running.some((other) => needOf(other) >= LARGE_BYTES);
  return (
    running.length < room.limit &&
    used + needOf(app) <= room.memoryBytes &&
    !isSecondLarge &&
    !running.some((other) => clash(app, other))
  );
}

/**
 * The waiting app to start now, or null when none fits. The one that needs
 * the most memory goes first, since the large apps take the longest and
 * run one after another. With a limit of one the apps run in their order.
 */
export function nextToRun(waiting, running, room) {
  const fitting = waiting.filter((app) => fitsBeside(app, running, room));
  if (room.limit === 1) {
    return fitting[0] ?? null;
  }
  return fitting.reduce(
    (first, app) =>
      first === null || needOf(app) > needOf(first) ? app : first,
    null,
  );
}

/**
 * Runs every app and hands each result to `report` in the order the apps
 * were given, as soon as every one before it has finished. `run` gets the
 * app and a function that says whether another app has run beside it.
 */
export async function runTogether(apps, room, run, report) {
  const waiting = [...apps];
  const running = new Map();
  const finished = new Map();
  const shared = new Set();
  let reported = 0;

  const start = (app) => {
    waiting.splice(waiting.indexOf(app), 1);
    if (running.size > 0) {
      for (const one of [app, ...running.keys()]) {
        shared.add(one);
      }
    }
    const finish = async () => {
      finished.set(app, await run(app, () => shared.has(app)));
      running.delete(app);
    };
    running.set(app, finish());
  };

  while (reported < apps.length) {
    for (
      let app = nextToRun(waiting, [...running.keys()], room);
      app !== null;
      app = nextToRun(waiting, [...running.keys()], room)
    ) {
      start(app);
    }
    await Promise.race(running.values());
    while (reported < apps.length && finished.has(apps[reported])) {
      report(finished.get(apps[reported]));
      reported++;
    }
  }
}
