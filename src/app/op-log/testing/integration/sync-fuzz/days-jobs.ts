import type { Mode } from './days-script';
// Written by days-tools/run.ts.
export const RUN = '0';
export const ARCHIVED = 60;
export const CLOCK_ERROR: Record<string, number> = { B: 0 };
export const DAYS: {
  p: string;
  mode: Mode;
  seed: number;
  s: string;
  engines: string[];
}[] = [];
