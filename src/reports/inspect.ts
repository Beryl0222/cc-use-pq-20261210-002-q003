import type { Document,Evidence } from "../wire/bundles.js";
import { approve,checkExplanation } from "../training/approval.js";
import { replay } from "../training/book.js";
import { calibrate } from "../training/calibrate.js";
import { clockStatus } from "../training/clock.js";
import { affected,lineCoverage,stationCoverage } from "../training/coverage.js";
import { id,int,lex,obj,only } from "../training/fields.js";
import { readRules,window,overlap,type Window } from "../training/policy.js";

export interface Request extends Window { cutoff:number }

export function request(input:unknown):Request {
  const source=obj(input,"report request");
  only(source,["start","end","cutoff"],"report request");
  return {...window(source.start,source.end),cutoff:int(source.cutoff,"receipt cutoff")};
}

export function inspect(input:unknown, documents:Document[],query:unknown) {
  const rules=readRules(input);
  const asked=request(query);
  const book=replay(rules,documents,asked.cutoff);
  const audit=approve(rules,book);
  const calibration=calibrate(rules,book,audit.decisions);
  const stations=rules.stations.map(station=>
    stationCoverage(rules,station,calibration.calibrated,asked));
  return {rules,asked,book,audit,calibration,stations,overall:lineCoverage(rules,stations,asked)};
}

export type Inspection=ReturnType<typeof inspect>;

export function preview(view:Inspection) {
  return {
    request:view.asked,
    line:view.overall,
    reasons:affected(view.stations,view.asked),
    clocks:view.rules.stations.map(station=>clockStatus(view.calibration.registry,station)),
    stations:view.stations.map(({pairs,...station})=>({
      ...station,
      pairs:pairs.map(({proofs,...pair})=>pair),
    })),
    sources:view.book.sources,
    loose:view.book.loose,
  };
}

export function stationStatus(view:Inspection,place:unknown) {
  const station=id(place,"station");
  const intervals=view.stations.find(row=>row.station===station);
  if (!intervals) throw new Error("unknown station "+station);
  const place_=view.rules.stations.find(row=>row.id===station)!;
  return {
    ...intervals,
    clock:clockStatus(view.calibration.registry,place_),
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
  const projection=view.calibration.calibrated
    .filter(row=>row.station===station.id && row.name===label)
    .map(row=>({local:row.local,certain:row.certain,possible:row.possible}));
  return {decision,history,windows,projection};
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

export function calibrationOrigins(view:Inspection) {
  const best=view.overall.best;
  if (!best) return [];
  const active=new Set(view.stations
    .filter(station=>station.intervals.some(span=>overlap(span,best)))
    .map(station=>station.station));
  const found=new Map<string,Evidence>();
  for (const row of view.calibration.calibrated) {
    if (!active.has(row.station) || row.projection.calibration!=="calibrated") continue;
    for (const record of row.projection.rates) found.set(record.file+"/"+record.from,record);
  }
  return [...found.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
}
