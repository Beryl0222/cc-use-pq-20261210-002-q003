import { lex } from "../training/fields.js";
import { gaps,joinWindows,type Window } from "../training/policy.js";
import { opened,type Body } from "./archive.js";

function extent(a:Window[],b:Window[]) {
  return joinWindows(a.flatMap(row=>gaps(row,b)));
}

function schedule(current:Body,station:string) {
  return current.stations.find(row=>row.station===station)?.pairs ?? [];
}

function token(row:Body["references"][number]) {
  return row.file+"/"+row.from+"/"+row.sha;
}

function calibrationToken(row:Body["calibrations"][number]) {
  return row.station+"/"+row.clock+"/"+row.name+"/"+row.revision+"/"+row.origin.file+"/"+row.origin.from;
}

export function compare(before:unknown,after:unknown) {
  const {body:old}=opened(before);
  const {body:newer}=opened(after);
  if (old.rules.event!==newer.rules.event || old.request.start!==newer.request.start ||
    old.request.end!==newer.request.end || old.request.cutoff>=newer.request.cutoff) {
    throw new Error("select successive reports from the same event and window");
  }
  const ids=[...new Set([...old.stations,...newer.stations].map(row=>row.station))].sort(lex);
  const oldTokens=new Set(old.references.map(token));
  const newTokens=new Set(newer.references.map(token));
  const oldCalibrations=new Set(old.calibrations.map(calibrationToken));
  const newCalibrations=new Set(newer.calibrations.map(calibrationToken));
  return {
    event:old.rules.event,
    old:{label:old.label,cutoff:old.request.cutoff},
    current:{label:newer.label,cutoff:newer.request.cutoff},
    newCoverage:extent(newer.line.shared,old.line.shared),
    lostCoverage:extent(old.line.shared,newer.line.shared),
    evidence:{
      entered:newer.references.filter(row=>!oldTokens.has(token(row))),
      left:old.references.filter(row=>!newTokens.has(token(row))),
    },
    calibrations:{
      entered:newer.calibrations.filter(row=>!oldCalibrations.has(calibrationToken(row))),
      left:old.calibrations.filter(row=>!newCalibrations.has(calibrationToken(row))),
    },
    stations:ids.map(id=>{
      const a=schedule(old,id),b=schedule(newer,id);
      return {station:id,earlier:a,later:b,newCoverage:extent(b,a),lostCoverage:extent(a,b)};
    }),
  };
}
