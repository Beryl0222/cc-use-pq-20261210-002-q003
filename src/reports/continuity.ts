import type { Pair,StationView } from "../training/coverage.js";
import { lex } from "../training/fields.js";
import { gaps,joinWindows,overlap,type Window } from "../training/policy.js";
import type { Inspection } from "./inspect.js";

interface Marker {
  station:string;
  at:number;
  left:string[];
  right:string[];
  inherited:string[];
  reason:"opened"|"closed"|"handover"|"changed_evidence";
}

function lanes(pair:Pair|undefined) {
  return pair ? [pair.left,pair.right] : [];
}

function event(station:string,at:number,a:Pair|undefined,b:Pair|undefined):Marker {
  const left=lanes(a),right=lanes(b);
  return {
    station,at,left,right,
    inherited:left.filter(lane=>right.includes(lane)),
    reason:!a?"opened":!b?"closed":
      left.every(lane=>right.includes(lane))?"changed_evidence":"handover",
  };
}

function transitions(view:StationView,scope:Window) {
  const current=view.pairs.filter(pair=>overlap(pair,scope));
  const all:Marker[]=[];
  for (const [n,row] of current.entries()) {
    const old=current[n-1];
    const active=old && old.end===row.start ? old : undefined;
    all.push(event(view.station,Math.max(scope.start,row.start),active,row));
    const next=current[n+1];
    if (!next || next.start!==row.end) {
      all.push(event(view.station,Math.min(scope.end,row.end),row,undefined));
    }
  }
  return all;
}

function measured(view:StationView,best:Window) {
  const pairs=view.pairs.filter(pair=>overlap(pair,best));
  const missing=gaps(best,pairs.map(({start,end})=>({start,end})));
  const used=new Set<string>();
  const details=pairs.map(row=>{
    const intersection=overlap(row,best)!;
    for (const trial of row.proofs) used.add(trial.row.origin.sha);
    return {...intersection,channels:lanes(row),trials:row.trials};
  });
  return {
    station:view.station,covered:missing.length===0,missing,
    switches:Math.max(0,details.length-1),proofCount:used.size,details,
  };
}

export function continuity(view:Inspection) {
  const scope={start:view.asked.start,end:view.asked.end};
  const best=view.overall.best;
  const points=view.stations.flatMap(station=>transitions(station,scope))
    .sort((a,b)=>a.at-b.at||lex(a.station,b.station)||lex(a.reason,b.reason));
  const period=best ? view.stations.map(station=>measured(station,best)):[];
  return {
    cutoff:view.asked.cutoff,scope,best,points,period,
    continuous:!!best && period.every(item=>item.covered),
    unavailable:joinWindows(view.overall.unavailable),
  };
}
