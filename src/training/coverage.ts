import type { Decision } from "./approval.js";
import type { Placement } from "./clocks.js";
import { lex } from "./fields.js";
import { gaps,joinWindows,overlap,type Channel,type Rules,type Station,type Window } from "./policy.js";

interface Candidate {
  channel:Channel;
  team:string;
  trial:Decision;
  placed:Placement;
}

/** A pair claim. `start`/`end` are the only part where both independent records
 *  certainly hold on the shared scale. `startRange`/`endRange` are the possible
 *  positions of each shared edge; the certain edge is the conservative end of
 *  each range. */
export interface Pair extends Window {
  left:string;
  right:string;
  trials:[string,string];
  proofs:[Decision,Decision];
  startRange:Window;
  endRange:Window;
}
export interface StationView {
  station:string;
  intervals:Window[];
  pairs:Pair[];
  missing:Window[];
  limited:{channel:string;eligible:number}[];
  clockLimited:{channel:string;clock:string;from:number;to:number;reason:string}[];
}

function intervalsFor(row:Decision):Placement[] {
  return row.placements;
}

function covering(row:Decision,slot:Window):Placement|undefined {
  return intervalsFor(row).find(span=>span.start<=slot.start && span.end>=slot.end);
}

function usableAt(row:Decision,slot:Window) {
  return row.status==="eligible" && covering(row,slot)!==undefined;
}

function candidates(station:Station,rows:Decision[],slot:Window,team:ReadonlyMap<string,string>): Candidate[] {
  const eligible=rows.filter(row=>usableAt(row,slot));
  const result:Candidate[]=[];
  for (const channel of station.channels) {
    const trials=eligible.filter(row=>row.row.channel===channel.id)
      .sort((a,b)=>b.row.start-a.row.start||lex(a.row.name,b.row.name));
    if (!trials.length) continue;
    const trial=trials[0];
    result.push({channel,trial,team:team.get(channel.observer)!,placed:covering(trial,slot)!});
  }
  return result;
}

function chosenPair(inputs:Candidate[],slot:Window):Pair|null {
  for (const [index,a] of inputs.entries()) {
    for (const b of inputs.slice(index+1)) {
      if (a.channel.household===b.channel.household || a.team===b.team) continue;
      const start=Math.max(slot.start,a.placed.start,b.placed.start);
      const end=Math.min(slot.end,a.placed.end,b.placed.end);
      if (start>=end) continue;
      return {...slot,start,end,left:a.channel.id,right:b.channel.id,
        trials:[a.trial.row.name,b.trial.row.name],proofs:[a.trial,b.trial],
        startRange:{start:Math.max(a.placed.startRange.start,b.placed.startRange.start),
          end:Math.max(a.placed.startRange.end,b.placed.startRange.end)},
        endRange:{start:Math.min(a.placed.endRange.start,b.placed.endRange.start),
          end:Math.min(a.placed.endRange.end,b.placed.endRange.end)}};
    }
  }
  return null;
}

function touching(a:Pair,b:Pair) {
  return a.end===b.start && a.left===b.left && a.right===b.right &&
    a.trials[0]===b.trials[0] && a.trials[1]===b.trials[1];
}

function clockAnswers(decisions:Decision[],station:Station,span:Window) {
  const result:StationView["clockLimited"]=[];
  for (const channel of station.channels) {
    const rows=decisions.filter(row=>row.row.station===station.id && row.row.channel===channel.id);
    if (rows.some(row=>row.status==="eligible")) continue;
    const blocked=rows.find(row=>overlap(row.row,span) && (row.placements.length===0 || row.note));
    if (!blocked) continue;
    result.push({channel:channel.id,clock:blocked.clock??"",
      from:Math.max(span.start,blocked.row.start),to:Math.min(span.end,blocked.row.end),
      reason:blocked.note??"no usable calibration"});
  }
  return result;
}

export function stationCoverage(rules:Rules,station:Station,decisions:Decision[],span:Window):StationView {
  const relevant=decisions.filter(row=>row.row.station===station.id && overlap(row.row,span));
  const eligible=relevant.filter(row=>row.status==="eligible");
  const team=new Map(rules.publishers.map(row=>[row.id,row.team]));
  const edges=new Set([span.start,span.end]);
  for (const item of eligible) for (const placed of intervalsFor(item)) {
    const clipped=overlap(placed,span);
    if (!clipped) continue;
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
    if (recent && touching(recent,pick)) {
      recent.end=pick.end;
      recent.endRange=pick.endRange;
    } else pairs.push({...pick});
  }
  const intervals=joinWindows(pairs.map(({start,end})=>({start,end})));
  return {station:station.id,intervals,pairs,missing:gaps(span,intervals),
    limited:station.channels.map(row=>({channel:row.id,eligible:eligible.filter(x=>x.row.channel===row.id).length})),
    clockLimited:clockAnswers(decisions,station,span)};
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
