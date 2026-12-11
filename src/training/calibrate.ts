import type { Decision } from "./approval.js";
import type { ClockRegistry, Projection } from "./clock.js";
import { buildRegistry, project } from "./clock.js";
import type { Book } from "./book.js";
import type { Rules, Window } from "./policy.js";

export interface CalibratedDecision {
  decision: Decision;
  station: string;
  channel: string;
  name: string;
  local: Window;
  certain: Window | null;
  possible: Window | null;
  projection: Projection;
}

export interface Calibration {
  registry: ClockRegistry;
  calibrated: CalibratedDecision[];
}

export function calibrate(rules: Rules, book: Book, decisions: Decision[]): Calibration {
  const registry = buildRegistry(rules, book.rates);
  const stations = new Map(rules.stations.map(station => [station.id, station]));
  const calibrated: CalibratedDecision[] = [];
  for (const decision of decisions) {
    const station = stations.get(decision.row.station);
    if (!station) continue;
    const local = {start: decision.row.start, end: decision.row.end};
    const projection = project(registry, station, local);
    calibrated.push({
      decision,
      station: station.id,
      channel: decision.row.channel,
      name: decision.row.name,
      local,
      certain: projection.certain,
      possible: projection.possible,
      projection,
    });
  }
  return {registry, calibrated};
}
