import type { Evidence } from "../wire/bundles.js";
import type { Book } from "./book.js";
import { clockRows,type CalibrationSource,type Placement } from "./clocks.js";
import type { Exercise, Located, Review } from "./entries.js";
import { lex } from "./fields.js";
import type { Rules, Station } from "./policy.js";

export type CheckStatus = "usable"|"same_team"|"wrong_frame"|"too_early"|"no_trial";
export type TrialStatus = "eligible"|"failed"|"pending"|"rejected";
export interface Checked {
  row:Located<Review>;
  status:CheckStatus;
}
export interface Decision {
  row:Located<Exercise>;
  status:TrialStatus;
  checks:Checked[];
  evidence:Evidence[];
  clock:string|null;
  placements:Placement[];
  note?:string;
}

function checkKey(station: string,name:string) {
  return station+"/"+name;
}

function check(row:Located<Review>,trial:Located<Exercise>|undefined,team:ReadonlyMap<string,string>):Checked {
  let status:CheckStatus="usable";
  if (!trial) status="no_trial";
  else if (row.trialRevision!==trial.revision || row.frame!==trial.origin.sha) status="wrong_frame";
  else if (row.minute<trial.minute) status="too_early";
  else if (team.get(trial.origin.publisher)===team.get(row.origin.publisher)) status="same_team";
  return {row,status};
}

function decide(trial: Located<Exercise>,checks:Checked[],clock:string|null,placements:Placement[],note?:string): Decision {
  const accepted=checks.filter(item=>item.status==="usable" && item.row.verdict==="accept");
  const rejected=checks.filter(item=>item.status==="usable" && item.row.verdict==="reject");
  let status:TrialStatus="eligible";
  if (!trial.passed) status="failed";
  else if (rejected.length) status="rejected";
  else if (!accepted.length) status="pending";
  return {
    row:trial,status,checks,
    evidence:[trial.origin,...checks.filter(x=>x.status==="usable").map(x=>x.row.origin)],
    clock,placements,...(note?{note}:{}),
  };
}

export function approve(rules:Rules,book:Book,pinned?:readonly CalibrationSource[]) {
  const team=new Map(rules.publishers.map(row=>[row.id,row.team]));
  const trials=new Map(book.trials.map(row=>[checkKey(row.station,row.name),row]));
  const checks=new Map<string,Checked[]>();
  const detached:Checked[]=[];
  for (const row of book.evaluations) {
    const key=checkKey(row.station,row.trial);
    const result=check(row,trials.get(key),team);
    if (result.status==="no_trial") {
      detached.push(result);
      continue;
    }
    const chosen=checks.get(key)??[];
    chosen.push(result);
    checks.set(key,chosen);
  }
  const clocked=new Map<string,ReturnType<typeof clockRows>[number]>();
  for (const station of rules.stations) {
    const rows=book.trials.filter(row=>row.station===station.id);
    for (const prepared of clockRows(book,station,rows,pinned)) clocked.set(prepared.row.origin.sha,prepared);
  }
  const decisions=book.trials.map(row=>{
    const prepared=clocked.get(row.origin.sha)!;
    return decide(row,checks.get(checkKey(row.station,row.name))??[],
      prepared.clock,prepared.placements,prepared.note);
  });
  decisions.sort((a,b)=>lex(a.row.station,b.row.station)||lex(a.row.channel,b.row.channel)||lex(a.row.name,b.row.name));
  return {decisions,detached};
}

export function checkExplanation(decisions:Decision[],station:Station,name:string) {
  const selected=decisions.find(row=>row.row.station===station.id && row.row.name===name);
  if (!selected) return {status:"absent" as const,name,station:station.id};
  return selected;
}
