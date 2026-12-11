import type { Evidence } from "../wire/bundles.js";
import type { Located, Calibration } from "./entries.js";
import { lex } from "./fields.js";
import type { Rules, Station, Window } from "./policy.js";

export type Rate = Located<Calibration>;

export interface Conflict {
  clock: string;
  at: number;
  sources: Evidence[];
  reason: "infeasible";
}

export interface Projection {
  station: string;
  clock: string;
  calibration: "identity" | "calibrated";
  local: Window;
  certain: Window | null;
  possible: Window | null;
  rates: Evidence[];
}

interface Piece {
  localStart: number;
  localEnd: number;
  low: number;
  high: number;
  drift: number;
  origin: Evidence;
}

export interface ClockRegistry {
  identity: Set<string>;
  pieces: Map<string, Piece[]>;
  conflicts: Conflict[];
  ratesByStation: Map<string, Rate[]>;
}

function piecesFor(rate: Rate): Piece {
  return {
    localStart: rate.start,
    localEnd: rate.end,
    low: rate.unified.start-rate.start,
    high: rate.unified.end-rate.end,
    drift: rate.drift,
    origin: rate.origin,
  };
}

function pieceAt(pieces: Piece[], local: number) {
  return pieces.find(piece => piece.localStart <= local && local < piece.localEnd);
}

function buildClock(clock: string, rates: Rate[]): {pieces: Piece[]; conflicts: Conflict[]} {
  const cuts = new Set<number>();
  const all: Piece[] = [];
  for (const rate of rates) {
    const piece = piecesFor(rate);
    all.push(piece);
    cuts.add(piece.localStart);
    cuts.add(piece.localEnd);
  }
  const marks = [...cuts].sort((a, b) => a-b);
  const pieces: Piece[] = [];
  const conflicts: Conflict[] = [];
  for (let n = 1; n < marks.length; n++) {
    const start = marks[n-1], end = marks[n];
    const covering = all.filter(piece => piece.localStart <= start && piece.localEnd >= end);
    if (!covering.length) continue;
    const sources = [...new Map(covering.map(piece => [piece.origin.file+"/"+piece.origin.from, piece.origin])).values()]
      .sort((a, b) => lex(a.file, b.file) || a.from-b.from);
    const low = Math.max(...covering.map(piece => piece.low));
    const high = Math.min(...covering.map(piece => piece.high));
    if (low > high) {
      conflicts.push({clock, at: start, sources, reason: "infeasible"});
      continue;
    }
    pieces.push({
      localStart: start, localEnd: end, low, high,
      drift: Math.max(...covering.map(piece => piece.drift)),
      origin: sources[0],
    });
  }
  return {pieces, conflicts};
}

export function buildRegistry(rules: Rules, rates: Rate[]): ClockRegistry {
  const clockOf = new Map<string, string>();
  const ratesByStation = new Map<string, Rate[]>();
  for (const station of rules.stations) {
    if (station.clock) clockOf.set(station.id, station.clock);
  }
  const byClock = new Map<string, Rate[]>();
  const identity = new Set<string>();
  for (const station of rules.stations) {
    if (!station.clock) identity.add(station.id);
  }
  const conflicts: Conflict[] = [];
  for (const rate of rates) {
    const expected = clockOf.get(rate.station);
    const bucket = ratesByStation.get(rate.station) ?? [];
    bucket.push(rate);
    ratesByStation.set(rate.station, bucket);
    if (!expected || expected !== rate.clock) {
      conflicts.push({clock: expected ?? rate.clock, at: rate.start,
        sources: [rate.origin], reason: "infeasible"});
      continue;
    }
    const rows = byClock.get(expected) ?? [];
    rows.push(rate);
    byClock.set(expected, rows);
  }
  const pieces = new Map<string, Piece[]>();
  for (const [clock, rows] of byClock) {
    const built = buildClock(clock, rows);
    pieces.set(clock, built.pieces);
    conflicts.push(...built.conflicts);
  }
  conflicts.sort((a, b) => lex(a.clock, b.clock) || a.at-b.at);
  return {identity, pieces, conflicts, ratesByStation};
}

function projectWith(clockPieces: Piece[], local: Window): Pick<Projection,"certain"|"possible"|"local"> {
  const cuts = new Set<number>([local.start, local.end]);
  for (const piece of clockPieces) {
    if (piece.localEnd <= local.start || piece.localStart >= local.end) continue;
    cuts.add(Math.max(local.start, piece.localStart));
    cuts.add(Math.min(local.end, piece.localEnd));
  }
  const marks = [...cuts].sort((a, b) => a-b);
  const covered: Window[] = [];
  for (let n = 1; n < marks.length; n++) {
    const start = marks[n-1], end = marks[n];
    if (start < end && pieceAt(clockPieces, start)) covered.push({start, end});
  }
  if (!covered.length) return {local, certain: null, possible: null};
  const unionStart = covered[0].start;
  const unionEnd = covered[covered.length-1].end;
  const piecesAtStart = clockPieces.filter(p => p.localStart <= local.start && p.localEnd > local.start);
  const piecesAtEnd = clockPieces.filter(p => p.localStart < local.end && p.localEnd >= local.end);
  // The whole local observation window must be calibrated; a partly covered window is
  // reported with its possible span but can never be a signable certain window.
  if (unionStart !== local.start || unionEnd !== local.end ||
      !piecesAtStart.length || !piecesAtEnd.length) {
    const possible = {
      start: unionStart + Math.max(...clockPieces
        .filter(p => p.localStart <= unionStart && p.localEnd > unionStart).map(p => p.low)),
      end: unionEnd + Math.min(...clockPieces
        .filter(p => p.localStart < unionEnd && p.localEnd >= unionEnd).map(p => p.high)),
    };
    return {local, certain: null, possible};
  }
  const drift = Math.max(...piecesAtStart.map(p => p.drift), ...piecesAtEnd.map(p => p.drift));
  const startLow = Math.max(...piecesAtStart.map(p => p.low));
  const startHigh = Math.min(...piecesAtStart.map(p => p.high));
  const endLow = Math.max(...piecesAtEnd.map(p => p.low));
  const endHigh = Math.min(...piecesAtEnd.map(p => p.high));
  const possible = {start: local.start+startLow, end: local.end+endHigh};
  const certain = {start: local.start+startHigh+drift, end: local.end+endLow-drift};
  if (certain.start >= certain.end) {
    return {local, certain: null, possible: possible.start < possible.end ? possible : null};
  }
  return {local, certain, possible};
}

export function project(registry: ClockRegistry, station: Station, local: Window): Projection {
  const rateRows = registry.ratesByStation.get(station.id) ?? [];
  const rates = [...new Map(rateRows.map(rate => [rate.origin.file+"/"+rate.origin.from, rate.origin])).values()]
    .sort((a, b) => lex(a.file, b.file) || a.from-b.from);
  if (!station.clock || registry.identity.has(station.id)) {
    return {station: station.id, clock: station.clock ?? station.id, calibration: "identity",
      local, certain: {...local}, possible: {...local}, rates};
  }
  const clockPieces = registry.pieces.get(station.clock) ?? [];
  const result = projectWith(clockPieces, local);
  return {station: station.id, clock: station.clock, calibration: "calibrated",
    ...result, rates};
}

export function clockStatus(registry: ClockRegistry, station: Station) {
  const rateRows = registry.ratesByStation.get(station.id) ?? [];
  const conflicts = registry.conflicts.filter(row => row.clock === station.clock);
  return {
    station: station.id,
    clock: station.clock,
    calibration: station.clock ? "calibrated" : "identity",
    rates: rateRows.map(rate => ({
      name: rate.name, revision: rate.revision, receipt: rate.minute,
      local: {start: rate.start, end: rate.end}, unified: rate.unified,
      drift: rate.drift, origin: rate.origin,
    })),
    conflicts,
  };
}
