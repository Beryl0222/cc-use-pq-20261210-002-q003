import { lex,unique } from "./fields.js";
import type { Bundle,Document,Evidence } from "../wire/bundles.js";
import { parseEntry,subject,type Calibration,type Exercise,type Located,type Review } from "./entries.js";
import type { Publisher,Rules } from "./policy.js";

export interface Disposition {
  file:string;
  code:string|null;
  issuer:string|null;
  minute:number|null;
  from:number;
  to:number;
  sha:string;
  status:"ready"|"duplicate"|"competing"|"incomplete"|"unknown";
  faults:Bundle["faults"];
}

function collect(documents:Document[],rules:Rules,cutoff:number) {
  unique(documents.map(row=>row.label),"document label");
  const authorised=new Set(rules.publishers.map(row=>row.id));
  const results:Disposition[]=[];
  const groups=new Map<string,{bundle:Bundle;line:Disposition}[]>();
  const ordered=documents.slice().sort((a,b)=>lex(a.label,b.label));
  for (const file of ordered) {
    for (const bundle of file.bundles) {
      const head=bundle.head;
      if (head && head.minute>cutoff) continue;
      const item:Disposition={
        file:file.label,code:head?.code??null,issuer:head?.publisher??null,minute:head?.minute??null,
        from:bundle.from,to:bundle.to,sha:bundle.hash,status:"incomplete",faults:bundle.faults,
      };
      results.push(item);
      if (!head || !bundle.accepted) continue;
      if (!authorised.has(head.publisher)) {
        item.status="unknown";
        continue;
      }
      const key=head.publisher+"/"+head.code;
      const values=groups.get(key)??[];
      values.push({bundle,line:item});
      groups.set(key,values);
    }
  }
  const chosen:Bundle[]=[];
  for (const rows of groups.values()) {
    if (rows.some(row=>row.line.sha!==rows[0].line.sha)) {
      for (const row of rows) row.line.status="competing";
      continue;
    }
    const [first,...more]=rows;
    first.line.status="ready";
    chosen.push(first.bundle);
    for (const row of more) row.line.status="duplicate";
  }
  return {results,chosen, loose:ordered.flatMap(file=>file.loose.length ? [{label:file.label,faults:file.loose}]:[])};
}

interface Current {
  last:Located;
  live:Located|null;
}

export interface Decision {
  ref:string|null;
  rev:number|null;
  minute:number;
  result:string;
  note?:string;
  origin:Evidence;
  prior?:Evidence;
}

function permitted(row:Located,rules:Rules,issuer:Publisher) {
  const place=rules.stations.find(station=>station.id===row.station);
  if (!place || !issuer.stations.includes(place.id)) return "outside station scope";
  if (row.kind==="trial") {
    const assigned=place.channels.find(channel=>channel.id===row.channel);
    if (!assigned || assigned.observer!==issuer.id || issuer.role!=="observer") {
      return "publisher cannot file that trial";
    }
  } else if (row.kind==="calibration") {
    // Any observer with scope on the station may calibrate its clocks; two such
    // observers then have equal entitlement and their filed ranges must agree.
    const known=place.channels.some(channel=>channel.clock===row.clock);
    if (!known || issuer.role!=="observer") return "publisher cannot calibrate that clock";
  } else if (row.kind==="review" || (row.kind==="cancel" && row.type==="review")) {
    if (issuer.role!=="reviewer") return "not a review publisher";
  } else if (row.kind==="cancel" && row.type==="calibration") {
    if (issuer.role!=="observer") return "not a calibration publisher";
  } else if (row.kind==="cancel" && row.type==="trial" && issuer.role!=="observer") {
    return "not a trial publisher";
  }
  return null;
}

function qualified(rules:Rules,bundles:Bundle[]) {
  const authorities=new Map(rules.publishers.map(row=>[row.id,row]));
  const rows:Located[]=[];
  const invalid:Decision[]=[];
  for (const bundle of bundles) {
    for (const line of bundle.lines) {
      const minute=bundle.head!.minute;
      let entry:Located;
      try {
        entry=parseEntry(line,minute);
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        invalid.push({ref:null,rev:null,minute,result:"invalid",note:e.message,origin:line.evidence});
        continue;
      }
      const note=permitted(entry,rules,authorities.get(entry.origin.publisher)!);
      if (note) invalid.push({ref:subject(entry),rev:entry.revision,minute,result:"unauthorised",note,origin:entry.origin});
      else rows.push(entry);
    }
  }
  rows.sort((a,b)=>a.minute-b.minute||a.revision-b.revision||lex(subject(a),subject(b))||
    lex(a.origin.file,b.origin.file)||a.origin.from-b.origin.from);
  return {rows,invalid};
}

function versionSlot(row: Located) {
  return [row.minute,subject(row),row.revision].join("/");
}

class History {
  private readonly current=new Map<string,Current>();
  private readonly simultaneous=new Map<string,Set<string>>();
  readonly decisions:Decision[]=[];

  constructor(rows:Located[]) {
    for (const row of rows) {
      const at=versionSlot(row);
      const values=this.simultaneous.get(at)??new Set<string>();
      values.add(row.origin.publisher+"/"+row.origin.sha);
      this.simultaneous.set(at,values);
    }
    for (const row of rows) this.decisions.push(this.apply(row));
  }

  private apply(row: Located): Decision {
    const ref=subject(row);
    const old=this.current.get(ref);
    const prior=old?.last;
    const base={ref,rev:row.revision,minute:row.minute,origin:row.origin,...(prior?{prior:prior.origin}:{})};
    if (prior && prior.origin.publisher!==row.origin.publisher) return {...base,result:"other_owner"};
    if (this.simultaneous.get(versionSlot(row))!.size>1) return {...base,result:"ambiguous"};
    if (prior && prior.revision>=row.revision) {
      return {...base,result:prior.revision===row.revision && prior.origin.sha===row.origin.sha?"repeat":"obsolete"};
    }
    if (row.revision!==(prior?.revision??0)+1) return {...base,result:"missing_revision"};
    if (row.kind==="cancel" && !old?.live) return {...base,result:"nothing_to_cancel"};
    const live=row.kind==="cancel" ? null : row;
    this.current.set(ref,{last:row,live});
    return {...base,result:live?(prior?"updated":"accepted"):"cancelled"};
  }

  open() {
    const trials:Located<Exercise>[]=[];
    const evaluations:Located<Review>[]=[];
    const calibrations:Located<Calibration>[]=[];
    const live=new Map<string,Located>();
    for (const [ref,{live:row}] of this.current) {
      if (row) live.set(ref,row);
      if (row?.kind==="trial") trials.push(row);
      if (row?.kind==="review") evaluations.push(row);
      if (row?.kind==="calibration") calibrations.push(row);
    }
    return {trials,evaluations,calibrations,live};
  }
}

export function replay(rules:Rules,sources:Document[],until:number) {
  const {results,chosen,loose}=collect(sources,rules,until);
  const {rows,invalid}=qualified(rules,chosen);
  const history=new History(rows);
  return { ...history.open(),sources:results,loose,decisions:[...invalid,...history.decisions] };
}
export type Book=ReturnType<typeof replay>;
