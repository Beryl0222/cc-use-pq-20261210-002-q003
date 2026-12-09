import { createHash } from "node:crypto";

export const LIMIT = 24576;
export const FILE_LIMIT = 32 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface Span {
  from: number;
  to: number;
  sha: string;
}

export type Record = (Span & { ok:true; fields:string[] }) | (Span & { ok:false; reason:string });

export function digest(data: Uint8Array|string) {
  return createHash("sha256").update(data).digest("hex");
}

function decode(raw: string): string[] {
  const fields = [];
  let word = "";
  let escaping = false;
  for (const char of raw) {
    if (escaping) {
      if (char === "n") word += "\n";
      else if (char === "r") word += "\r";
      else if (char === "t") word += "\t";
      else if (char === "\\" || char === "|") word += char;
      else throw new Error("unknown escape");
      escaping = false;
    } else if (char === "\\") {
      escaping = true;
    } else if (char === "|") {
      fields.push(word);
      word = "";
    } else {
      if (char < " ") throw new Error("raw control character");
      word += char;
    }
  }
  if (escaping) throw new Error("unfinished escape");
  fields.push(word);
  return fields;
}

export function render(fields: readonly string[]) {
  const chars: RecordMap = { "\\":"\\\\", "|":"\\|", "\n":"\\n", "\r":"\\r", "\t":"\\t" };
  const line = fields.map(word=>word.replace(/[\\|\r\n\t]/g,char=>chars[char])).join("|");
  const written = Buffer.from(line+"\n");
  if (written.length>LIMIT) throw new Error("record exceeds limit");
  return written;
}

type RecordMap = { [char:string]: string };

export class Decoder {
  private readonly body = Buffer.allocUnsafe(LIMIT);
  private full = createHash("sha256");
  private filled = 0;
  private at = 0;
  private start = 0;
  private tooLong = false;
  private ended = false;

  constructor(private readonly take: (record:Record)=>void) {}

  private append(bytes: Buffer) {
    this.full.update(bytes);
    if (this.tooLong) return;
    if (this.filled + bytes.length > LIMIT) {
      this.tooLong = true;
      return;
    }
    bytes.copy(this.body,this.filled);
    this.filled += bytes.length;
  }

  private deliver(end: number, cut = false) {
    const range = {from:this.start,to:end,sha:this.full.digest("hex")};
    let fields: string[];
    try {
      if (this.tooLong) throw new Error("record exceeds limit");
      if (cut) throw new Error("unfinished record");
      let endOfContent = this.filled-1;
      if (this.body[endOfContent-1]===13) endOfContent--;
      fields = decode(utf8.decode(this.body.subarray(0,endOfContent)));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      this.take({ ...range,ok:false,reason:error.message });
      return;
    }
    this.take({ ...range,ok:true,fields });
  }

  push(bytes: Buffer) {
    if (this.ended) throw new Error("decoder closed");
    if (this.at+bytes.length>FILE_LIMIT) throw new Error("data exceeds maximum file size");
    for (let index=0;index<bytes.length;) {
      const newline=bytes.indexOf(10,index);
      const end=newline<0 ? bytes.length : newline+1;
      const length=end-index;
      this.append(bytes.subarray(index,end));
      this.at += length;
      index=end;
      if (newline<0) continue;
      this.deliver(this.at);
      this.start=this.at;
      this.filled=0;
      this.tooLong=false;
      this.full=createHash("sha256");
    }
  }

  finish() {
    if (this.ended) return;
    this.ended=true;
    if (this.start<this.at) this.deliver(this.at,true);
  }
}
