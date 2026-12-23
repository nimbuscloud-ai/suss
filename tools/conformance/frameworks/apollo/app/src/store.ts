import { GraphQLError } from "graphql";

export interface CuratorRecord {
  id: string;
  name: string;
}

export interface ExhibitRecord {
  id: string;
  title: string;
  wing: string;
  curatorId: string | null;
  closed: boolean;
}

export interface PassRecord {
  id: string;
  exhibitId: string;
  visitor: string;
}

export const EXHIBITS: ExhibitRecord[] = [
  {
    id: "ex-1",
    title: "Bronze Mask",
    wing: "west",
    curatorId: "cur-1",
    closed: false,
  },
  {
    id: "ex-2",
    title: "Glass Bowl",
    wing: "east",
    curatorId: null,
    closed: false,
  },
  {
    id: "ex-closed",
    title: "Sun Dial",
    wing: "west",
    curatorId: "cur-1",
    closed: true,
  },
];

const CURATORS: Record<string, CuratorRecord> = {
  "cur-1": { id: "cur-1", name: "Ada Vance" },
};

const NOTES: Record<string, string> = {
  "ex-1": "Handle with gloves",
};

const RESERVED = new Set<string>(["ex-1:Sam"]);
let nextPass = 2;

export function listExhibits(wing: string | null): ExhibitRecord[] {
  return wing === null
    ? EXHIBITS
    : EXHIBITS.filter((exhibit) => exhibit.wing === wing);
}

export async function findExhibitAsync(
  id: string,
): Promise<ExhibitRecord | null> {
  return EXHIBITS.find((exhibit) => exhibit.id === id) ?? null;
}

export function findCurator(id: string): CuratorRecord | null {
  return CURATORS[id] ?? null;
}

export function readNote(exhibitId: string): string | undefined {
  return NOTES[exhibitId];
}

export function createPass(exhibitId: string, visitor: string): PassRecord {
  const key = `${exhibitId}:${visitor}`;
  if (RESERVED.has(key)) {
    throw new GraphQLError("Pass already reserved");
  }
  RESERVED.add(key);
  const id = `pass-${nextPass}`;
  nextPass += 1;
  return { id, exhibitId, visitor };
}
