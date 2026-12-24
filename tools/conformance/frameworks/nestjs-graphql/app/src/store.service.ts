import { ConflictException, Injectable } from "@nestjs/common";

import type { Curator, Exhibit, Pass } from "./models";

const EXHIBITS: Exhibit[] = [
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

const CURATORS: Record<string, Curator> = {
  "cur-1": { id: "cur-1", name: "Ada Vance" },
};

const NOTES: Record<string, string> = {
  "ex-1": "Handle with gloves",
};

@Injectable()
export class StoreService {
  private readonly reserved = new Set<string>(["ex-1:Sam"]);
  private nextPass = 2;

  listExhibits(wing?: string): Exhibit[] {
    return wing === undefined
      ? EXHIBITS
      : EXHIBITS.filter((exhibit) => exhibit.wing === wing);
  }

  findExhibit(id: string): Exhibit | null {
    return EXHIBITS.find((exhibit) => exhibit.id === id) ?? null;
  }

  findCurator(id: string): Curator | null {
    return CURATORS[id] ?? null;
  }

  readNote(exhibitId: string): string | undefined {
    return NOTES[exhibitId];
  }

  createPass(exhibitId: string, visitor: string): Pass {
    const key = `${exhibitId}:${visitor}`;
    if (this.reserved.has(key)) {
      throw new ConflictException("Pass already reserved");
    }
    this.reserved.add(key);
    const id = `pass-${this.nextPass}`;
    this.nextPass += 1;
    return { id, exhibitId, visitor };
  }
}
