import type { Evidence } from "../wire/bundles.js";
import type { Book } from "./book.js";
import type { Calibration, Exercise, Located } from "./entries.js";
import { lex } from "./fields.js";
import type { Station, Window } from "./policy.js";

/** A received clock calibration. Offsets translate clock readings onto the shared scale:
 *  shared = reading + offset, with the offset anywhere in [low, high].
 *  The receipt minute is recorded separately from the validity interval. */
export interface CalibrationSource {
  name:string;
  revision:number;
  station:string;
  clock:string;
  validFrom:number;
  validTo:number;
  low:number;
  high:number;
  receipt:number;
  origin:Evidence;
}

/** A stretch of clock readings on which every calibration active there agrees
 *  on a common offset range. */
export interface ClockSpan extends Window {
  low:number;
  high:number;
  calibrations:string[];
}

/** Overlapping calibrations whose offset ranges do not meet. Neither wins. */
export interface ClockConflict {
  station:string;
  clock:string;
  from:number;
  to:number;
  low:number;
  high:number;
  calibrations:string[];
}

export interface ClockView {
  station:string;
  clock:string;
  spans:ClockSpan[];
  conflicts:ClockConflict[];
}

/** How one observation lands on the shared scale.
 *  `startRange`/`endRange` are the possible positions of each recorded endpoint.
 *  `start`/`end` is the part that is certainly covered under every admitted offset. */
export interface Placement extends Window {
  clock:string;
  calibrations:string[];
  recorded:Window;
  startRange:Window;
  endRange:Window;
  possible:Window;
  clamped:boolean;
}

export interface ClockedRow {
  row:Located<Exercise>;
  clock:string|null;
  placements:Placement[];
  note?:string;
}

export function calibrationSource(row:Located<Calibration>):CalibrationSource {
  return {name:row.name,revision:row.revision,station:row.station,clock:row.clock,
    validFrom:row.validFrom,validTo:row.validTo,low:row.low,high:row.high,
    receipt:row.minute,origin:row.origin};
}

/** Every live calibration for one desk clock, ordered independently of arrival order. */
export function calibrationsFor(book:Book,station:string,clock:string,
  pinned?:readonly CalibrationSource[]):CalibrationSource[] {
  const found:CalibrationSource[]=[];
  if (pinned) {
    for (const row of pinned) if (row.station===station && row.clock===clock) found.push(row);
  } else {
    for (const live of book.live.values()) {
      if (live.kind!=="calibration" || live.station!==station || live.clock!==clock) continue;
      found.push(calibrationSource(live));
    }
  }
  return found.sort((a,b)=>a.validFrom-b.validFrom||a.validTo-b.validTo||
    a.low-b.low||a.high-b.high||lex(a.name,b.name)||a.revision-b.revision||
    lex(a.origin.sha,b.origin.sha));
}

function split(found:CalibrationSource[]):ClockView {
  const spans:ClockSpan[]=[];
  const conflicts:ClockConflict[]=[];
  if (!found.length) return {station:"",clock:"",spans,conflicts};
  const marks=[...new Set(found.flatMap(row=>[row.validFrom,row.validTo]))].sort((a,b)=>a-b);
  for (let n=1;n<marks.length;n++) {
    const from=marks[n-1],to=marks[n];
    const active=found.filter(row=>row.validFrom<=from && row.validTo>=to);
    if (!active.length) continue;
    const low=Math.max(...active.map(row=>row.low));
    const high=Math.min(...active.map(row=>row.high));
    const names=active.map(row=>row.name).sort(lex);
    if (low>high) conflicts.push({station:found[0].station,clock:found[0].clock,
      from,to,low,high,calibrations:names});
    else spans.push({start:from,end:to,low,high,calibrations:names});
  }
  return {station:found[0].station,clock:found[0].clock,spans,conflicts};
}

export function clockView(book:Book,station:string,clock:string,
  pinned?:readonly CalibrationSource[]):ClockView {
  const view=split(calibrationsFor(book,station,clock,pinned));
  return {...view,station,clock};
}

export function placements(view:ClockView,row:Located<Exercise>):Placement[] {
  const result:Placement[]=[];
  if (!view.spans.length) return result;
  for (const span of view.spans) {
    // The calibration only speaks for readings inside its validity interval.
    // Clip the recorded readings to that interval; outside it no offset is
    // claimed, so it can add neither certainty nor an edge.
    const coveredStart=Math.max(row.start,span.start);
    const coveredEnd=Math.min(row.end,span.end);
    if (coveredStart>=coveredEnd) continue;
    const start=coveredStart+span.high;
    const end=coveredEnd+span.low;
    if (start>=end) continue;
    result.push({start,end,clock:view.clock,calibrations:span.calibrations,
      recorded:{start:row.start,end:row.end},
      startRange:{start:coveredStart+span.low,end:coveredStart+span.high},
      endRange:{start:coveredEnd+span.low,end:coveredEnd+span.high},
      possible:{start:row.start+span.low,end:row.end+span.high},
      clamped:coveredStart>row.start||coveredEnd<row.end});
  }
  return result;
}

/** Which clock a trial belongs to. An explicit clock on the trial wins when the
 *  station knows it; otherwise the channel assignment applies. */
export function assignClock(station:Station,row:Located<Exercise>) {
  const channel=station.channels.find(item=>item.id===row.channel);
  if (!channel) return {clock:null,note:"observation names no known channel"};
  const declared=channel.clock??null;
  if (row.clock!==undefined) {
    if (declared!==null && row.clock!==declared) {
      return {clock:null,note:"observation clock does not belong to its channel"};
    }
    if (declared===null && !station.channels.some(item=>item.clock===row.clock)) {
      return {clock:null,note:"observation clock is not assigned to this station"};
    }
    return {clock:row.clock,note:undefined};
  }
  return {clock:declared,note:undefined};
}

/** Map eligible observations onto their certain shared-scale intervals.
 *  Observations with no clock keep their recorded window, exactly as before. */
export function clockRows(book:Book,station:Station,rows:Located<Exercise>[],
  pinned?:readonly CalibrationSource[]):ClockedRow[] {
  const views=new Map<string,ClockView>();
  const viewFor=(clock:string)=>{
    let view=views.get(clock);
    if (!view) { view=clockView(book,station.id,clock,pinned); views.set(clock,view); }
    return view;
  };
  return rows.map(row=>{
    const assigned=assignClock(station,row);
    if (assigned.note) return {row,clock:null,placements:[],note:assigned.note};
    const clock=assigned.clock;
    if (!clock) {
      return {row,clock:null,placements:[{start:row.start,end:row.end,clock:"",calibrations:[],
        recorded:{start:row.start,end:row.end},
        startRange:{start:row.start,end:row.start},
        endRange:{start:row.end,end:row.end},
        possible:{start:row.start,end:row.end},clamped:false}]};
    }
    const view=viewFor(clock);
    const mapped=placements(view,row);
    if (mapped.length) return {row,clock,placements:mapped};
    const overlapping=view.conflicts.some(item=>item.from<row.end&&item.to>row.start);
    return {row,clock,placements:mapped,note:overlapping?
      "clock calibration conflicts over the recorded observation":"no submitted calibration covers the recorded observation"};
  });
}

/** Clock names a station knows: channel assignments, policy declarations and
 *  any clock for which a calibration was received. */
export function stationClockNames(book:Book,station:Station,
  pinned?:readonly CalibrationSource[]) {
  const names=new Set<string>();
  for (const channel of station.channels) if (channel.clock) names.add(channel.clock);
  if (pinned) {
    for (const row of pinned) if (row.station===station.id) names.add(row.clock);
    return [...names].sort(lex);
  }
  for (const live of book.live.values()) {
    if (live.kind==="calibration" && live.station===station.id) names.add(live.clock);
  }
  return [...names].sort(lex);
}

export function stationClocks(book:Book,station:Station,scope:Window,
  pinned?:readonly CalibrationSource[]) {
  const names=new Set(stationClockNames(book,station,pinned));
  for (const row of book.trials) {
    if (row.station!==station.id) continue;
    const assigned=assignClock(station,row);
    if (assigned.clock) names.add(assigned.clock);
  }
  const views=[...names].sort(lex).map(clock=>clockView(book,station.id,clock,pinned));
  const uncalibrated:{clock:string;station:string;from:number;to:number}[]=[];
  for (const view of views) {
    if (!view.spans.length) {
      uncalibrated.push({clock:view.clock,station:view.station,from:scope.start,to:scope.end});
      continue;
    }
    let at=scope.start;
    for (const span of view.spans) {
      const start=Math.max(span.start,scope.start);
      const end=Math.min(span.end,scope.end);
      if (start>=end) continue;
      if (at<start) uncalibrated.push({clock:view.clock,station:view.station,from:at,to:start});
      at=Math.max(at,end);
    }
    if (at<scope.end) uncalibrated.push({clock:view.clock,station:view.station,from:at,to:scope.end});
  }
  return {station:station.id,clocks:views,
    calibrations:views.flatMap(view=>calibrationsFor(book,station.id,view.clock,pinned)),
    uncalibrated,conflicts:views.flatMap(view=>view.conflicts)};
}

export type StationClockInfo=ReturnType<typeof stationClocks>;


