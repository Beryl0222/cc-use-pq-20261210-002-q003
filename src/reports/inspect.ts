import type { Document,Evidence } from "../wire/bundles.js";
import { approve,checkExplanation } from "../training/approval.js";
import { replay } from "../training/book.js";
import { stationClocks,type CalibrationSource } from "../training/clocks.js";
import { affected,lineCoverage,stationCoverage } from "../training/coverage.js";
import { id,int,lex,obj,only } from "../training/fields.js";
import { readRules,window,type Window } from "../training/policy.js";

export interface Request extends Window { cutoff:number }

export function request(input:unknown):Request {
  const source=obj(input,"report request");
  only(source,["start","end","cutoff"],"report request");
  return {...window(source.start,source.end),cutoff:int(source.cutoff,"receipt cutoff")};
}

export function inspect(input:unknown, documents:Document[],query:unknown,
  pinned?:readonly CalibrationSource[]) {
  const rules=readRules(input);
  const asked=request(query);
  const book=replay(rules,documents,asked.cutoff);
  const audit=approve(rules,book,pinned);
  const stations=rules.stations.map(station=>stationCoverage(rules,station,audit.decisions,asked));
  const clocks=rules.stations.map(station=>stationClocks(book,station,asked,pinned));
  return {rules,asked,book,audit,stations,clocks,overall:lineCoverage(rules,stations,asked)};
}

export type Inspection=ReturnType<typeof inspect>;

export function preview(view:Inspection) {
  return {
    request:view.asked,
    line:view.overall,
    reasons:affected(view.stations,view.asked),
    stations:view.stations.map(({pairs,...station})=>({
      ...station,
      pairs:pairs.map(({proofs,...pair})=>pair),
    })),
    clocks:view.clocks,
    clocked:view.audit.decisions.filter(row=>row.clock!==null).map(row=>({
      station:row.row.station,channel:row.row.channel,name:row.row.name,revision:row.row.revision,
      receipt:row.row.minute,clock:row.clock,recorded:{start:row.row.start,end:row.row.end},
      certain:row.placements.map(placed=>({start:placed.start,end:placed.end})),
      possible:row.placements.map(placed=>({start:placed.possible.start,end:placed.possible.end})),
      startRanges:row.placements.map(placed=>({start:placed.startRange.start,end:placed.startRange.end})),
      endRanges:row.placements.map(placed=>({start:placed.endRange.start,end:placed.endRange.end})),
      ...(row.note?{note:row.note}:{}),
    })),
    sources:view.book.sources,
    loose:view.book.loose,
  };
}

export function stationStatus(view:Inspection,place:unknown) {
  const station=id(place,"station");
  const intervals=view.stations.find(row=>row.station===station);
  if (!intervals) throw new Error("unknown station "+station);
  return {
    ...intervals,
    clocks:view.clocks.find(row=>row.station===station),
    trials:view.audit.decisions.filter(row=>row.row.station===station),
    detached:view.audit.detached.filter(row=>row.row.station===station),
  };
}

export function trace(view:Inspection,place:unknown,trial:unknown) {
  const station=view.rules.stations.find(row=>row.id===id(place,"station"));
  if (!station) throw new Error("unknown station");
  const label=id(trial,"trial");
  const decision=checkExplanation(view.audit.decisions,station,label);
  const history=view.book.decisions.filter(row=>row.ref==="trial/"+station.id+"/"+label);
  const windows=view.stations.find(row=>row.station===station.id)!.pairs
    .filter(row=>row.trials.includes(label)).map(({proofs,...data})=>data);
  return {decision,history,windows};
}

/** Calibrations for one station and optional clock. */
export function clocks(view:Inspection,place:unknown,which?:unknown) {
  const station=id(place,"station");
  const info=view.clocks.find(row=>row.station===station);
  if (!info) throw new Error("unknown station "+station);
  if (which===undefined) return info;
  const clock=id(which,"clock");
  const found=info.clocks.find(row=>row.clock===clock);
  if (!found) throw new Error("unknown clock "+clock);
  return {...found,calibrations:info.calibrations.filter(row=>row.clock===clock),
    uncalibrated:info.uncalibrated.filter(row=>row.clock===clock)};
}

export function origins(view:Inspection) {
  const best=view.overall.best;
  if (!best) return [];
  const found=new Map<string,Evidence>();
  for (const station of view.stations) for (const pair of station.pairs) {
    if (pair.end<=best.start || pair.start>=best.end) continue;
    for (const member of pair.proofs) for (const record of member.evidence) {
      found.set(record.file+"/"+record.from,record);
    }
  }
  return [...found.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
}

/** Evidence for every selected pair, including its calibration receipts when the
 *  pair was placed by a desk clock. This is the portion an archive must keep so
 *  that later calibration edits cannot strand an old report. */
export function originsDetailed(view:Inspection) {
  const records=new Map<string,Evidence>();
  const calibrations=new Map<string,CalibrationSource>();
  const best=view.overall.best;
  for (const station of view.stations) for (const pair of station.pairs) {
    if (best && (pair.end<=best.start || pair.start>=best.end)) continue;
    for (const member of pair.proofs) {
      for (const record of member.evidence) records.set(record.file+"/"+record.from,record);
      if (!member.clock) continue;
      // Only the calibrations named by the placements that actually built this
      // pair; unrelated or merely present calibrations are not cited.
      const consulted=new Set(member.placements.flatMap(placed=>placed.calibrations));
      const info=view.clocks.find(row=>row.station===member.row.station);
      for (const source of info?.calibrations ?? []) {
        if (source.clock!==member.clock || !consulted.has(source.name)) continue;
        calibrations.set(source.station+"/"+source.clock+"/"+source.name+"/"+source.revision,source);
      }
    }
  }
  return {
    references:[...records.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from),
    calibrations:[...calibrations.values()].sort((a,b)=>lex(a.station,b.station)||lex(a.clock,b.clock)||
      a.validFrom-b.validFrom||lex(a.name,b.name)||a.revision-b.revision||
      lex(a.origin.file,b.origin.file)||a.origin.from-b.origin.from),
  };
}
