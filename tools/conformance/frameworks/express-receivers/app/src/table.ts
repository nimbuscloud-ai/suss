import type { Express } from "express";

export const registry: Record<string, (app: Express) => void> = {};
