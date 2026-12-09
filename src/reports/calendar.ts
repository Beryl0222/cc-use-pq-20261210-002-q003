import { id,int,lex,many,obj,only,unique } from "../training/fields.js";
import { gaps,joinWindows,overlap,window,type Window } from "../training/policy.js";
import type { Inspection } from "./inspect.js";

interface Visit extends Window {
  id:string;
  duration:number;
  stations:string[];
}

function read(input:unknown,available:Set<string>): Visit[] {
  const visits=many(input,"visits",1,80,raw=>{
    const row=obj(raw,"visit request");
    only(row,["id","start","end","duration","stations"],"visit request");
    const span=window(row.start,row.end);
    const stations=many(row.stations,"stations",1,60,entry=>id(entry,"station"));
    unique(stations,"requested station");
    if (stations.some(name=>!available.has(name))) throw new Error("unknown requested station");
    return {...span,id:id(row.id,"visit"),duration:int(row.duration,"visit duration",1,span.end-span.start),
      stations:stations.sort(lex)};
  });
  unique(visits.map(row=>row.id),"visit");
  return visits;
}

function intersect(places: Window[],criteria:Window[]) {
  const results:Window[]=[];
  let left=0,right=0;
  while(left<places.length && right<criteria.length) {
    const found=overlap(places[left],criteria[right]);
    if (found) results.push(found);
    if (places[left].end<criteria[right].end) left++;
    else right++;
  }
  return results;
}

function possible(view:Inspection,row:Visit,occupied:Map<string,Window[]>) {
  const requested=overlap(row,view.asked);
  if (!requested) return {windows:[],stationLimits:[]};
  const stationLimits=row.stations.map(station=>{
    const saved=view.stations.find(item=>item.station===station)!;
    const clear=gaps(requested,occupied.get(station)??[]);
    return {station,windows:intersect(saved.intervals,clear)};
  });
  const intersected=stationLimits.reduce((all,item)=>intersect(all,item.windows),[requested]);
  return {windows:intersected.filter(w=>w.end-w.start>=row.duration),
    stationLimits:stationLimits.map(item=>({station:item.station,windows:joinWindows(item.windows)}))};
}

export function calendar(view:Inspection,input:unknown) {
  const places=new Set(view.stations.map(item=>item.station));
  const visits=read(input,places);
  const occupied=new Map<string,Window[]>();
  const assignments=[];
  for (const visit of visits) {
    const fitted=possible(view,visit,occupied);
    const first=fitted.windows[0];
    const accepted=first ? {start:first.start,end:first.start+visit.duration}:null;
    if (accepted) {
      for (const station of visit.stations) {
        const options=occupied.get(station)??[];
        occupied.set(station,joinWindows([...options,accepted]));
      }
    }
    assignments.push({visit:visit.id,stations:visit.stations,allocated:accepted,available:fitted.windows,
      stationLimits:fitted.stationLimits});
  }
  return {cutoff:view.asked.cutoff,assignments,usage:[...occupied].sort(([a],[b])=>lex(a,b))
    .map(([station,windows])=>({station,windows}))};
}
