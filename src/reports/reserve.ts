import type { Decision } from "../training/approval.js";
import { lex } from "../training/fields.js";
import { joinWindows,overlap,type Station,type Window } from "../training/policy.js";
import type { Inspection } from "./inspect.js";

interface PairChoice {
  lanes:[string,string];
  teams:[string,string];
  families:[string,string];
}
interface Detail extends Window {
  choices:PairChoice[];
  noOptionAfterLoss:string[];
}

function teams(view:Inspection) {
  return new Map(view.rules.publishers.map(row=>[row.id,row.team]));
}

function relevant(view:Inspection,station:Station,span:Window) {
  return view.audit.decisions.filter(row=>row.row.station===station.id &&
    row.status==="eligible" && row.placements.some(placed=>overlap(placed,span)));
}

function boundOf(entry:Decision,span:Window) {
  const placed=entry.placements.find(row=>overlap(row,span));
  if (!placed) return null;
  return overlap(placed,span);
}

function bounds(entries:Decision[],span:Window) {
  const marks=new Set([span.start,span.end]);
  for (const entry of entries) {
    const clipped=boundOf(entry,span);
    if (!clipped) continue;
    marks.add(clipped.start);
    marks.add(clipped.end);
  }
  return [...marks].sort((a,b)=>a-b);
}

function countChoices(station:Station,available:Set<string>,publishers:Map<string,string>) {
  const surviving=station.channels.filter(row=>available.has(row.id));
  const pairs:PairChoice[]=[];
  for (const [index,left] of surviving.entries()) {
    for (const right of surviving.slice(index+1)) {
      const a=publishers.get(left.observer)!,b=publishers.get(right.observer)!;
      if (a===b || left.household===right.household) continue;
      pairs.push({lanes:[left.id,right.id],teams:[a,b],families:[left.household,right.household]});
    }
  }
  return pairs;
}

function inspectStation(view:Inspection,station:Station,span:Window) {
  const rows=relevant(view,station,span);
  const publishers=teams(view);
  const points=bounds(rows,span);
  const segments:Detail[]=[];
  for (let i=1;i<points.length;i++) {
    const start=points[i-1],end=points[i];
    const available=new Set(rows.filter(row=>row.placements.some(placed=>
      placed.start<=start && placed.end>=end)).map(row=>row.row.channel));
    const choices=countChoices(station,available,publishers);
    const noOptionAfterLoss=[...available].filter(lane=>
      choices.length>0 && choices.every(row=>row.lanes.includes(lane))).sort(lex);
    segments.push({start,end,choices,noOptionAfterLoss});
  }
  const stable=joinWindows(segments.filter(segment=>segment.choices.length>0 && segment.noOptionAfterLoss.length===0));
  const single=joinWindows(segments.filter(segment=>segment.noOptionAfterLoss.length>0));
  return {station:station.id,stable,single,segments};
}

export function reserves(view:Inspection,requested:Window) {
  const span={start:requested.start,end:requested.end};
  return {span,stations:view.rules.stations.map(station=>inspectStation(view,station,span))};
}
