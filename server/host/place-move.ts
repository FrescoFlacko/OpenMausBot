import type { Surface } from "../surface.ts";

export interface ComputerSelection<Source, Data> {
  generation: string;
  botId: string;
  source: Source;
  text: string;
  dataContext?: Data;
  mounted?: Surface;
  selected?: Surface;
  fresh?: boolean;
  previousSurface?: Surface;
}
