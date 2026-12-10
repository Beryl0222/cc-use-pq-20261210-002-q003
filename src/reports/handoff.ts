import { id,lex } from "../training/fields.js";
import type { Decision } from "../training/approval.js";
import type { Inspection } from "./inspect.js";

function trialSummary(entry:Decision) {
  const row=entry.row;
  return {
    station:row.station,
    channel:row.channel,
    name:row.name,
    revision:row.revision,
    receipt:row.minute,
    from:row.start,
    to:row.end,
    clock:entry.clock,
    ...(entry.clock?{certain:entry.placements.map(placed=>({start:placed.start,end:placed.end})),
      possible:entry.placements.map(placed=>({start:placed.possible.start,end:placed.possible.end}))}:{}),
    ...(entry.note?{note:entry.note}:{}),
    state:entry.status,
    provenance:row.origin,
  };
}

function eligibleReviewer(view:Inspection,station:string,observer:string) {
  const observed=view.rules.publishers.find(row=>row.id===observer);
  return view.rules.publishers.filter(row=>row.role==="reviewer" &&
    row.team!==observed?.team && row.stations.includes(station)).map(row=>row.id);
}

export function queue(view:Inspection,reviewer?:unknown) {
  const person=reviewer===undefined ? null : id(reviewer,"reviewer");
  if (person && !view.rules.publishers.some(row=>row.id===person && row.role==="reviewer")) {
    throw new Error("reviewer is not registered");
  }
  const ready=view.audit.decisions.filter(row=>row.status==="pending").flatMap(row=>{
    const reviewers=eligibleReviewer(view,row.row.station,row.row.origin.publisher);
    return person && !reviewers.includes(person) ? [] : [{
      ...trialSummary(row),
      eligibleReviewers:reviewers,
      blockedBy:row.checks.map(item=>({receipt:item.row.minute,status:item.status,origin:item.row.origin})),
    }];
  });
  ready.sort((a,b)=>a.from-b.from||a.receipt-b.receipt||lex(a.station,b.station)||lex(a.name,b.name));
  const received=view.audit.detached.filter(item=>!person || item.row.origin.publisher===person)
    .map(item=>({station:item.row.station,name:item.row.name,trial:item.row.trial,origin:item.row.origin}));
  return {cutoff:view.asked.cutoff,reviewer:person,queue:ready,unmatchedReviews:received};
}

export function receipt(view:Inspection,which:unknown) {
  const who=id(which,"publisher");
  const publisher=view.rules.publishers.find(row=>row.id===who);
  if (!publisher) throw new Error("unknown publisher");
  const inScope=new Set(publisher.stations);
  const recent=view.book.decisions.filter(row=>row.origin.publisher===who);
  const present=view.audit.decisions.filter(row=>
    inScope.has(row.row.station) && row.row.origin.publisher===who).map(trialSummary);
  const ownChecks=view.audit.decisions.flatMap(entry=>entry.checks
    .filter(row=>row.row.origin.publisher===who).map(row=>({trial:row.row.trial,status:row.status,
      verdict:row.row.verdict,station:row.row.station,origin:row.row.origin})));
  return {
    cutoff:view.asked.cutoff,
    publisher:who,
    role:publisher.role,
    packs:view.book.sources.filter(row=>row.issuer===who),
    submitted:present,
    ownChecks,
    decisions:recent.map(({prior,...item})=>item),
  };
}
