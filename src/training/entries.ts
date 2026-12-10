import type { Evidence, Line } from "../wire/bundles.js";
import { id,int,optionalText,signed,sha,valueText } from "./fields.js";
import { window,type Window } from "./policy.js";

interface Base {
  name:string;
  revision:number;
  station:string;
}

export interface Exercise extends Base,Window {
  kind:"trial";
  channel:string;
  passed:boolean;
  comment:string;
  clock?:string;
}
export interface Calibration extends Base {
  kind:"calibration";
  clock:string;
  validFrom:number;
  validTo:number;
  low:number;
  high:number;
  comment:string;
}
export interface Review extends Base {
  kind:"review";
  trial:string;
  trialRevision:number;
  verdict:"accept"|"reject";
  frame:string;
}
export interface Cancellation extends Base {
  kind:"cancel";
  type:"trial"|"review"|"calibration";
  reason:string;
}

export type Entry=Exercise|Calibration|Review|Cancellation;
export type Located<T extends Entry=Entry>=T & { origin:Evidence; minute:number };

export function subject(row: Entry) {
  return (row.kind==="cancel"?row.type:row.kind)+"/"+row.station+"/"+row.name;
}

export function parseEntry(row:Line,minute:number): Located {
  const [kind,name,revision,station,...rest]=row.fields;
  const base={name:id(name,"entry"),revision:int(revision,"revision",1,99999),
    station:id(station,"station"),origin:row.evidence,minute};
  if (kind==="TRIAL" && (rest.length===5 || rest.length===6)) {
    const [channel,start,end,result,comment,clock]=rest;
    if (result!=="pass" && result!=="fail") throw new Error("unknown trial result");
    return {...base,kind:"trial",channel:id(channel,"channel"),...window(start,end),
      passed:result==="pass",comment:valueText(comment,"trial comment"),
      ...(clock===undefined?{}:{clock:id(clock,"clock")})};
  }
  if (kind==="CLOCK" && rest.length===6) {
    const [clock,from,to,low,high,comment]=rest;
    const span=window(from,to);
    const near=signed(low,"earliest offset");
    const far=signed(high,"latest offset");
    if (near>far) throw new Error("calibration range is inverted");
    return {...base,kind:"calibration",clock:id(clock,"clock"),validFrom:span.start,validTo:span.end,
      low:near,high:far,comment:valueText(comment,"calibration comment")};
  }
  if (kind==="CLOCK") throw new Error("clock correction is not accepted; file a new calibration");
  if (kind==="CHECK" && rest.length===4) {
    const [trial,rev,verdict,frame]=rest;
    if (verdict!=="accept" && verdict!=="reject") throw new Error("unknown check result");
    return {...base,kind:"review",trial:id(trial,"trial"),trialRevision:int(rev,"trial revision",1,99999),
      verdict,frame:sha(frame,"trial proof")};
  }
  if (kind==="CANCEL" && rest.length===2) {
    const [type,reason]=rest;
    if (type!=="trial" && type!=="review" && type!=="calibration") throw new Error("unknown cancellation subject");
    return {...base,kind:"cancel",type,reason:valueText(reason,"withdrawal reason")};
  }
  throw new Error("unknown row shape");
}
