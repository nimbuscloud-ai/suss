/**
 * `suss <command> --help`, which prints the part of the usage text that
 * belongs to one command.
 *
 * The usage text stays one string, so a change to a command's flags is
 * one edit in one place. This file cuts that string up by its headings:
 * the command's synopsis lines, its entry under `Commands:`, and every
 * `Options (...)` section whose heading names the command.
 */

interface Section {
  heading: string;
  lines: string[];
}

const HEADING = /^[A-Z][A-Za-z ]*(?: \(.*\))?:$/;

/**
 * The help for one command, or null when the usage text has nothing for
 * that name.
 */
export function commandHelp(usage: string, command: string): string | null {
  if (!/^[a-z]+$/.test(command)) {
    return null;
  }

  const sections = sectionsOf(usage);
  const synopsis = (
    sections.find((s) => s.heading === "Usage:")?.lines ?? []
  ).filter((line) => line.startsWith(`  suss ${command} `));
  const entry = commandEntry(sections, command);
  if (synopsis.length === 0 && entry.length === 0) {
    return null;
  }

  const options = sections.filter(
    (s) =>
      s.heading.startsWith("Options (") && namesCommand(s.heading, command),
  );
  const parts = [
    ["Usage:", ...synopsis].join("\n"),
    entry.join("\n"),
    ...options.map((s) => [s.heading, ...s.lines].join("\n")),
    "Run `suss --help` for every command.",
  ];
  return parts.filter((part) => part !== "").join("\n\n");
}

function sectionsOf(usage: string): Section[] {
  const sections: Section[] = [];
  for (const line of usage.split("\n")) {
    if (HEADING.test(line)) {
      sections.push({ heading: line, lines: [] });
      continue;
    }

    sections.at(-1)?.lines.push(line);
  }
  for (const section of sections) {
    while (section.lines.at(-1)?.trim() === "") {
      section.lines.pop();
    }
  }
  return sections;
}

/** The command's paragraph under `Commands:`, which runs until the next entry. */
function commandEntry(sections: Section[], command: string): string[] {
  const lines = sections.find((s) => s.heading === "Commands:")?.lines ?? [];
  const start = lines.findIndex((line) =>
    new RegExp(`^ {2}${command} {2,}\\S`).test(line),
  );
  if (start === -1) {
    return [];
  }

  const entry = [lines[start] ?? ""];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("   ")) {
      break;
    }

    entry.push(line);
  }
  return entry;
}

/** Whether a heading such as `Options (init, extract, inspect)` has the command as a word. */
function namesCommand(heading: string, command: string): boolean {
  return heading
    .slice("Options (".length, -2)
    .split(/[^a-z-]+/)
    .includes(command);
}
