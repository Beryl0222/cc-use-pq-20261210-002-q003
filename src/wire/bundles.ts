import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { id,int,sha } from "../training/fields.js";
import { Decoder,digest,FILE_LIMIT,render,type Record } from "./notation.js";

export interface Head {
  publisher: string;
  code: string;
  minute: number;
}
export interface Evidence {
  file: string;
  publisher: string;
  bundle: string;
  from: number;
  to: number;
  sha: string;
}
export interface Line {
  fields: string[];
  evidence: Evidence;
}
interface Fault { offset:number; why:string }
export interface Bundle {
  head: Head|null;
  from: number;
  to: number;
  hash: string;
  accepted: boolean;
  lines: Line[];
  faults: Fault[];
}
export interface Document {
  label: string;
  length: number;
  hash: string;
  bundles: Bundle[];
  loose: Fault[];
}

const MAX_ROWS=12000;
const MAX_BUNDLES=1000;
type Decoded=Extract<Record,{ok:true}>;

function header(row: Decoded): Head {
  const [_,version,publisher,code,minute]=row.fields;
  if (row.fields.length!==5 || version!=="1") throw new Error("invalid opening");
  return {publisher:id(publisher,"publisher"),code:id(code,"bundle"),minute:int(minute,"receipt minute")};
}

class Pending {
  readonly from: number;
  end: number;
  readonly head: Head|null;
  readonly faults: Fault[]=[];
  readonly lines: Line[]=[];
  readonly bound=createHash("sha256");
  readonly whole=createHash("sha256");

  constructor(private readonly label:string,row: Decoded) {
    this.from=row.from;
    this.end=row.to;
    this.whole.update(Buffer.from(row.sha,"hex"));
    try {
      this.head=header(row);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      this.head=null;
      this.error(row.from,e.message);
    }
  }

  error(offset: number,why: string) {
    if (this.faults.length<32) this.faults.push({offset,why});
  }

  add(row: Record) {
    this.end=row.to;
    this.whole.update(Buffer.from(row.sha,"hex"));
    if (!row.ok) {
      this.error(row.from,row.reason);
      return;
    }
    if (!this.head) return;
    if (this.lines.length>=MAX_ROWS) {
      this.error(row.from,"too many rows");
      return;
    }
    this.bound.update(Buffer.from(row.sha,"hex"));
    this.lines.push({fields:row.fields,evidence:{
      file:this.label,publisher:this.head.publisher,bundle:this.head.code,from:row.from,to:row.to,sha:row.sha,
    }});
  }

  finish(close?: Decoded): Bundle {
    if (close) {
      this.end=close.to;
      this.whole.update(Buffer.from(close.sha,"hex"));
      try {
        if (close.fields.length!==3) throw new Error("invalid closing row");
        if (int(close.fields[1],"closing count",0,MAX_ROWS)!==this.lines.length) this.error(close.from,"incorrect closing count");
        if (sha(close.fields[2],"closing digest")!==this.bound.digest("hex")) this.error(close.from,"incorrect closing digest");
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        this.error(close.from,e.message);
      }
    } else {
      this.error(this.end,"missing closing row");
    }
    return {
      from:this.from,to:this.end,head:this.head,hash:this.whole.digest("hex"),
      accepted:this.head!==null && !this.faults.length,faults:this.faults,lines:this.faults.length?[]:this.lines,
    };
  }
}

class Collection {
  private pending: Pending|null=null;
  private readonly bundles:Bundle[]=[];
  private readonly loose:Fault[]=[];
  private length=0;
  private readonly hash=createHash("sha256");
  private readonly decoder=new Decoder(row=>this.dispatch(row));

  constructor(private readonly label:string) {}

  private save(bundle: Bundle) {
    if (this.bundles.length>=MAX_BUNDLES) throw new Error("too many bundles");
    this.bundles.push(bundle);
  }

  private dispatch(row: Record) {
    if (row.ok && row.fields[0]==="BEGIN") {
      if (this.pending) this.save(this.pending.finish());
      this.pending=new Pending(this.label,row);
      return;
    }
    if (!this.pending) {
      if (this.loose.length<32) this.loose.push({offset:row.from,why:row.ok?"row without opening":row.reason});
    } else if (row.ok && row.fields[0]==="END") {
      this.save(this.pending.finish(row));
      this.pending=null;
    } else {
      this.pending.add(row);
    }
  }

  push(bytes: Buffer) {
    this.decoder.push(bytes);
    this.length+=bytes.length;
    this.hash.update(bytes);
  }

  finish(): Document {
    this.decoder.finish();
    if (this.pending) this.save(this.pending.finish());
    return {label:this.label,bundles:this.bundles,loose:this.loose,length:this.length,hash:this.hash.digest("hex")};
  }
}

export function decode(label:string,data: Iterable<Buffer>) {
  const collection=new Collection(label);
  for (const bytes of data) collection.push(bytes);
  return collection.finish();
}

export async function read(label:string,file:string,width:number) {
  const fd=await open(file,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const before=await fd.stat({bigint:true});
    if (!before.isFile() || before.size>BigInt(FILE_LIMIT)) throw new Error(label+" must be a bounded input file");
    const form=new Collection(label);
    for await (const chunk of fd.createReadStream({autoClose:false,highWaterMark:width})) form.push(chunk as Buffer);
    const result=form.finish();
    const after=await fd.stat({bigint:true});
    if (BigInt(result.length)!==before.size || before.size!==after.size ||
      before.mtimeNs!==after.mtimeNs || before.ctimeNs!==after.ctimeNs) throw new Error("source changed while reading");
    return result;
  } finally {
    await fd.close();
  }
}

export function pack(head:Head, rows:string[][]) {
  if (rows.length>MAX_ROWS) throw new Error("too many rows");
  const begin=render(["BEGIN","1",head.publisher,head.code,String(head.minute)]);
  const proof=createHash("sha256");
  let length=begin.length;
  const frames=rows.map(row=>{
    if (row[0]==="BEGIN" || row[0]==="END") throw new Error("closing or opening inside body");
    const raw=render(row);
    length+=raw.length;
    if (length>FILE_LIMIT) throw new Error("bundle exceeds file limit");
    proof.update(Buffer.from(digest(raw),"hex"));
    return raw;
  });
  const end=render(["END",String(rows.length),proof.digest("hex")]);
  if (length+end.length>FILE_LIMIT) throw new Error("bundle exceeds file limit");
  return Buffer.concat([begin,...frames,end]);
}
