/**
 * The application code, which calls only the generated SDK. The SDK
 * functions are where the paths are written.
 */

import { HarvestService, listOrchards, plantTree } from "./api/sdk.gen";

export async function orchardNames() {
  const { data } = await listOrchards();
  return data;
}

export async function plant(orchardId: string, species: string) {
  return plantTree({ path: { orchardId }, body: { species } });
}

export async function harvest(orchardId: string, season: string) {
  return HarvestService.recordHarvest({ path: { orchardId, season } });
}
