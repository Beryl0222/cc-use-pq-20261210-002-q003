import type { Document,Evidence } from "../wire/bundles.js";
import { digest } from "../wire/notation.js";
import { id,int,lex,many,obj,only,sha,unique } from "../training/fields.js";
import { readRules } from "../training/policy.js";
import { calibrationOrigins,inspect,origins,request,type Inspection } from "./inspect.js";

interface BundleProof { file:string; code:string; from:number; to:number; sha:string }

export interface Body {
  schema:1;
  label:string;
  rules:Inspection["rules"];
  request:Inspection["asked"];
  line:Inspection["overall"];
  stations:{station:string;pairs:{start:number;end:number;channels:string[];trials:string[]}[]}[];
  references:Evidence[];
  calibrations:Evidence[];
  bundles:BundleProof[];
}
export interface Archive { body:Body; checksum:string }

export function ordered(value:unknown):string {
  if (value===null || typeof value==="string" || typeof value==="boolean" ||
    (typeof value==="number" && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return "["+value.map(ordered).join(",")+"]";
  if (value && typeof value==="object") {
    const record=value as Record<string,unknown>;
    return "{"+Object.keys(record).sort(lex).map(k=>JSON.stringify(k)+":"+ordered(record[k])).join(",")+"}";
  }
  throw new Error("unsupported archive value");
}

function bundlesFor(view:Inspection,references:Evidence[]) {
  const output=new Map<string,BundleProof>();
  const files=new Map<string,Inspection["book"]["sources"]>();
  for (const record of view.book.sources) {
    if (record.status!=="ready") continue;
    const rows=files.get(record.file)??[];
    rows.push(record);
    files.set(record.file,rows);
  }
  for (const row of references) {
    const source=files.get(row.file)?.find(r=>r.code===row.bundle && r.issuer===row.publisher &&
      r.from<row.from && r.to>row.to);
    if (!source) throw new Error("trial evidence does not match approved input");
    output.set(row.file+"/"+source.from,{file:row.file,code:row.bundle,from:source.from,to:source.to,sha:source.sha});
  }
  return [...output.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
}

export function issue(view:Inspection,input:unknown):Archive {
  const label=id(input,"archive label");
  const best=view.overall.best;
  if (!best) throw new Error("no qualifying continuous period");
  const references=origins(view);
  const calibrations=calibrationOrigins(view);
  const body:Body={schema:1,label,rules:view.rules,request:view.asked,line:view.overall,
    stations:view.stations.map(row=>({station:row.station,pairs:row.pairs
      .filter(v=>v.end>best.start && v.start<best.end)
      .map(v=>({start:Math.max(v.start,best.start),end:Math.min(v.end,best.end),channels:[v.left,v.right],trials:v.trials}))})),
    references,calibrations,
    bundles:bundlesFor(view,[...references,...calibrations])};
  return {body,checksum:digest(ordered(body))};
}

function bounds(row:Record<string,unknown>,name:string) {
  const from=int(row.from,name+" start",0,32*1024*1024-1);
  const to=int(row.to,name+" end",from+1,32*1024*1024);
  return {from,to};
}

function validateReferences(body:Record<string,unknown>) {
  const bundles=many(body.bundles,"archive bundles",1,48000,raw=>{
    const row=obj(raw,"archive bundle");
    only(row,["file","code","from","to","sha"],"archive bundle");
    return {file:id(row.file,"file"),code:id(row.code,"bundle"),...bounds(row,"bundle"),
      sha:sha(row.sha,"bundle checksum")};
  });
  unique(bundles.map(row=>row.file+"/"+row.from),"archive bundle");
  const readEvidence=(field:string,min:number)=>many(body[field],field,min,400000,raw=>{
    const row=obj(raw,"archive evidence");
    only(row,["file","publisher","bundle","from","to","sha"],"archive evidence");
    return {
      file:id(row.file,"file"),publisher:id(row.publisher,"publisher"),bundle:id(row.bundle,"bundle"),
      ...bounds(row,"evidence"),sha:sha(row.sha,"evidence checksum"),
    };
  });
  const reference=readEvidence("references",1);
  const calibrations=body.calibrations===undefined?[]:readEvidence("calibrations",0);
  unique([...reference,...calibrations].map(row=>row.file+"/"+row.from),"archive reference");
  const matching=new Map<string,typeof bundles>();
  for (const row of bundles) {
    const key=row.file+"/"+row.code;
    const group=matching.get(key)??[];
    group.push(row);
    matching.set(key,group);
  }
  for (const row of [...reference,...calibrations]) {
    const group=matching.get(row.file+"/"+row.bundle)??[];
    if (!group.some(item=>item.from<row.from && item.to>row.to)) {
      throw new Error("archive reference is outside its bundle");
    }
  }
}

export function opened(raw:unknown):Archive {
  const data=obj(raw,"archive");
  only(data,["body","checksum"],"archive");
  const body=obj(data.body,"body");
  only(body,["schema","label","rules","request","line","stations","references","calibrations","bundles"],"body");
  if (body.schema!==1 || !Array.isArray(body.references) || !Array.isArray(body.bundles) ||
    !Array.isArray(body.stations) ||
    (body.calibrations!==undefined && !Array.isArray(body.calibrations))) throw new Error("invalid archive schema");
  id(body.label,"archive label");
  readRules(body.rules);
  request(body.request);
  validateReferences(body);
  const checksum=sha(data.checksum,"archive checksum");
  if (checksum!==digest(ordered(body))) throw new Error("archive changed");
  return {body:{...(body as unknown as Body),
    calibrations:(body.calibrations??[]) as Body["calibrations"]},checksum};
}

function firstDiff(left:unknown,right:unknown,path:string):string|null {
  if (left===right) return null;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length!==right.length) return path+".length";
    for (let i=0;i<left.length;i++) {
      const change=firstDiff(left[i],right[i],path+"["+i+"]");
      if (change) return change;
    }
    return null;
  }
  if (left && right && typeof left==="object" && typeof right==="object" &&
    !Array.isArray(left) && !Array.isArray(right)) {
    const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
    const keys=[...new Set([...Object.keys(a),...Object.keys(b)])].sort(lex);
    for (const key of keys) {
      const change=firstDiff(a[key],b[key],path+"."+key);
      if (change) return change;
    }
    return null;
  }
  return path;
}

export function verify(value:unknown, files:Document[]) {
  const old=opened(value);
  const current=inspect(old.body.rules,files,old.body.request);
  if (!current.overall.best) return {verified:false,field:"body.line.best",issue:old.body.label,current:null};
  const rebuild=issue(current,old.body.label);
  const field=firstDiff(old.body,rebuild.body,"body");
  return {verified:field===null&&rebuild.checksum===old.checksum,field,issue:old.body.label,current:rebuild.checksum};
}

export function cited(value:unknown,files:Document[],received:unknown) {
  const name=id(received,"record name");
  const archive=opened(value);
  const proof=[];
  for (const reference of [...archive.body.references,...archive.body.calibrations]) {
    const original=files.find(row=>row.label===reference.file);
    const expected=archive.body.bundles.find(row=>row.file===reference.file &&
      row.from<reference.from && row.to>reference.to && row.code===reference.bundle);
    const bundle=original?.bundles.find(row=>row.accepted && row.from===expected?.from &&
      row.to===expected?.to && row.hash===expected?.sha);
    const record=bundle?.lines.find(item=>item.evidence.from===reference.from &&
      item.evidence.to===reference.to && item.evidence.sha===reference.sha &&
      item.evidence.publisher===reference.publisher);
    if (!record) throw new Error("archived reference cannot be checked");
    if (record.fields[1]===name) proof.push(record);
  }
  return proof;
}
