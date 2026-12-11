import { id,int,lex,many,obj,only,unique,valueText } from "./fields.js";

export interface Window { start:number; end:number }
export interface Publisher { id:string; role:"observer"|"reviewer"; team:string; stations:string[] }
export interface Channel { id:string; household:string; observer:string }
export interface Station {
  id:string;
  label:string;
  clock:string|null;
  channels:Channel[];
}
export interface Rules {
  event:string;
  publishers:Publisher[];
  stations:Station[];
  requiredDuration:number;
}

export function window(start:unknown,end:unknown):Window {
  const first=int(start,"start",0,999999);
  return {start:first,end:int(end,"end",first+1,1_000_000)};
}

export function readRules(input:unknown):Rules {
  const root=obj(input,"rules");
  only(root,["event","publishers","stations","requiredDuration"],"rules");
  const stations=many(root.stations,"stations",1,60,item=>{
    const station=obj(item,"station");
    only(station,["id","label","clock","channels"],"station");
    const clock=station.clock===undefined||station.clock===null?null:id(station.clock,"station clock");
    const channels=many(station.channels,"channels",2,12,raw=>{
      const channel=obj(raw,"channel");
      only(channel,["id","household","observer"],"channel");
      return {id:id(channel.id,"channel"),household:id(channel.household,"shared supply set"),
        observer:id(channel.observer,"observer")};
    });
    unique(channels.map(row=>row.id),"station channel");
    return {id:id(station.id,"station"),label:valueText(station.label,"label"),
      clock,
      channels:channels.sort((a,b)=>lex(a.id,b.id))};
  });
  unique(stations.map(row=>row.id),"station");
  const known=new Set(stations.map(row=>row.id));
  const publishers=many(root.publishers,"publishers",2,120,item=>{
    const issuer=obj(item,"publisher");
    only(issuer,["id","role","team","stations"],"publisher");
    if (issuer.role!=="observer" && issuer.role!=="reviewer") throw new Error("unrecognized publisher role");
    const stations=many(issuer.stations,"scope",1,60,scope=>id(scope,"station scope"));
    unique(stations,"scope");
    if (stations.some(id=>!known.has(id))) throw new Error("unknown station scope");
    return {id:id(issuer.id,"publisher"),role:issuer.role,team:id(issuer.team,"team"),stations:stations.sort(lex)} as Publisher;
  });
  unique(publishers.map(row=>row.id),"publisher");
  const owner=new Map(publishers.map(row=>[row.id,row]));
  for (const station of stations) {
    for (const channel of station.channels) {
      const issuer=owner.get(channel.observer);
      if (issuer?.role!=="observer" || !issuer.stations.includes(station.id)) {
        throw new Error("channel has no authorized observer: "+station.id+"/"+channel.id);
      }
    }
    if (!publishers.some(row=>row.role==="reviewer" && row.stations.includes(station.id))) {
      throw new Error("station has no authorized reviewer");
    }
  }
  return {event:id(root.event,"event"),requiredDuration:int(root.requiredDuration,"required duration",1),
    stations:stations.sort((a,b)=>lex(a.id,b.id)),publishers:publishers.sort((a,b)=>lex(a.id,b.id))};
}

export function overlap<T extends Window>(a:T,b:Window): Window|null {
  const start=Math.max(a.start,b.start);
  const end=Math.min(a.end,b.end);
  return start<end ? {start,end} : null;
}

export function joinWindows(input: Window[]): Window[] {
  const ordered=input.slice().sort((a,b)=>a.start-b.start||a.end-b.end);
  const out:Window[]=[];
  for (const span of ordered) {
    const last=out.at(-1);
    if (last && span.start<=last.end) {
      last.end=Math.max(last.end,span.end);
    } else {
      out.push({start:span.start,end:span.end});
    }
  }
  return out;
}

export function gaps(block:Window,spans:Window[]):Window[] {
  let next=block.start;
  const gaps:Window[]=[];
  for (const item of joinWindows(spans)) {
    const span=overlap(item,block);
    if (!span) continue;
    if (next<span.start) gaps.push({start:next,end:span.start});
    next=span.end;
  }
  if (next<block.end) gaps.push({start:next,end:block.end});
  return gaps;
}
