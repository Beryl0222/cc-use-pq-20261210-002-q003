import type { Decision } from "./approval.js";
import { lex } from "./fields.js";
import { gaps,joinWindows,overlap,type Channel,type Rules,type Station,type Window } from "./policy.js";

interface Candidate {
  channel:Channel;
  team:string;
  trial:Decision;
}
export interface Pair extends Window {
  left:string;
  right:string;
  trials:[string,string];
  proofs:[Decision,Decision];
}
export interface StationView {
  station:string;
  intervals:Window[];
  pairs:Pair[];
  missing:Window[];
  limited:{channel:string;eligible:number}[];
}

function usableAt(row:Decision,slot:Window) {
  return row.status==="eligible" && row.row.start<=slot.start && row.row.end>=slot.end;
}

function candidates(station:Station,rows:Decision[],slot:Window,team:ReadonlyMap<string,string>): Candidate[] {
  const eligible=rows.filter(row=>usableAt(row,slot));
  const result:Candidate[]=[];
  for (const channel of station.channels) {
    const trials=eligible.filter(row=>row.row.channel===channel.id);
    if (trials.length) result.push({channel,trial:trials[0],team:team.get(channel.observer)!});
  }
  return result;
}

function chosenPair(inputs:Candidate[],span:Window):Pair|null {
  for (const [index,a] of inputs.entries()) {
    for (const b of inputs.slice(index+1)) {
      if (a.channel.household===b.channel.household || a.team===b.team) continue;
      return {...span,left:a.channel.id,right:b.channel.id,
        trials:[a.trial.row.name,b.trial.row.name],proofs:[a.trial,b.trial]};
    }
  }
  return null;
}

function touching(a:Pair,b:Pair) {
  return a.end===b.start && a.left===b.left && a.right===b.right &&
    a.trials[0]===b.trials[0] && a.trials[1]===b.trials[1];
}

export function stationCoverage(rules:Rules,station:Station,decisions:Decision[],span:Window):StationView {
  const relevant=decisions.filter(row=>row.row.station===station.id && overlap(row.row,span));
  const eligible=relevant.filter(row=>row.status==="eligible");
  const team=new Map(rules.publishers.map(row=>[row.id,row.team]));
  const edges=new Set([span.start,span.end]);
  for (const item of eligible) {
    const clipped=overlap(item.row,span)!;
    edges.add(clipped.start);
    edges.add(clipped.end);
  }
  const marks=[...edges].sort((a,b)=>a-b);
  const pairs:Pair[]=[];
  for (let n=1;n<marks.length;n++) {
    const slot={start:marks[n-1],end:marks[n]};
    const pick=chosenPair(candidates(station,eligible,slot,team),slot);
    if (!pick) continue;
    const recent=pairs.at(-1);
    if (recent && touching(recent,pick)) recent.end=pick.end;
    else pairs.push(pick);
  }
  const intervals=joinWindows(pairs.map(({start,end})=>({start,end})));
  return {station:station.id,intervals,pairs,missing:gaps(span,intervals),
    limited:station.channels.map(row=>({channel:row.id,eligible:eligible.filter(x=>x.row.channel===row.id).length}))};
}

function common(a:Window[],b:Window[]) {
  const result:Window[]=[];
  let left=0,right=0;
  while(left<a.length && right<b.length) {
    const there=overlap(a[left],b[right]);
    if (there) result.push(there);
    if (a[left].end<b[right].end) left++;
    else right++;
  }
  return result;
}

export function lineCoverage(rules:Rules, stations:StationView[],requested:Window) {
  const shared=stations.reduce((view,station)=>common(view,station.intervals),[requested]);
  const ready=shared.filter(row=>row.end-row.start>=rules.requiredDuration);
  const best=ready.slice().sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start)[0]??null;
  return {shared,ready,best,duration:rules.requiredDuration,unavailable:gaps(requested,shared)};
}

export function affected(stations:StationView[],requested:Window) {
  const all=new Set([requested.start,requested.end]);
  for (const station of stations) for (const missing of station.missing) {
    all.add(missing.start);
    all.add(missing.end);
  }
  const marks=[...all].sort((a,b)=>a-b);
  return marks.slice(1).flatMap((end,i)=>{
    const span={start:marks[i],end};
    const reasons=stations.filter(view=>view.missing.some(row=>overlap(row,span)))
      .map(view=>view.station).sort(lex);
    return reasons.length ? [{...span,stations:reasons}] : [];
  });
}
