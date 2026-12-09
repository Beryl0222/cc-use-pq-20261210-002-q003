import assert from "node:assert/strict";
import { test } from "node:test";
import { Decoder,LIMIT,digest,render,type Record } from "../src/wire/notation.js";
import { decode,pack } from "../src/wire/bundles.js";
import { parts,parse,run,sheet } from "./example.js";

function scanned(chunks:Buffer[]) {
  const result:Record[]=[];
  const decoder=new Decoder(row=>result.push(row));
  for (const chunk of chunks) decoder.push(chunk);
  decoder.finish();
  decoder.finish();
  return result;
}

test("all split points retain escaping, CRLF, Unicode and byte offsets",()=>{
  const fields=["记录","双路\\告示","一|二","换\r\n行\t😀"];
  const frame=render(fields);
  const dos=Buffer.concat([frame.subarray(0,-1),Buffer.from("\r\n")]);
  const another=render(["B","","末"]);
  const all=Buffer.concat([dos,another]);
  const expected=scanned([all]);
  assert.deepEqual(expected,[
    {ok:true,fields,from:0,to:dos.length,sha:digest(dos)},
    {ok:true,fields:["B","","末"],from:dos.length,to:all.length,sha:digest(another)},
  ]);
  for (let offset=0;offset<=all.length;offset++) {
    assert.deepEqual(scanned([all.subarray(0,offset),Buffer.alloc(0),all.subarray(offset)]),expected);
  }
  assert.deepEqual(scanned(parts(all,1)),expected);
});

test("malformed escapes, UTF-8 and unfinished inputs keep positional error evidence",()=>{
  const strange=Buffer.from("X\\z\n");
  const invalid=Buffer.from([0xff,10]);
  const incomplete=Buffer.from("终");
  const valid=render(["A","确定"]);
  const rows=scanned(parts(Buffer.concat([strange,invalid,valid,incomplete]),1));
  assert.equal(rows.length,4);
  assert.deepEqual(rows[0],{ok:false,reason:"unknown escape",from:0,to:strange.length,sha:digest(strange)});
  const bad=rows[1];
  assert.equal(bad.ok,false);
  if (!bad.ok) assert.match(bad.reason,/encoding|encoded/i);
  assert.equal(bad.from,strange.length);
  assert.equal(bad.to,strange.length+invalid.length);
  assert.equal(rows[2].ok,true);
  assert.equal(rows[3].ok,false);
  if (!rows[3].ok) assert.match(rows[3].reason,/unfinished record/);
  assert.equal(rows[3].sha,digest(incomplete));
});

test("oversize and line boundary recovery do not expose partial records",()=>{
  const large=Buffer.concat([Buffer.alloc(LIMIT+30,65),Buffer.from([10])]);
  const ok=render(["small","中文"]);
  const stream=Buffer.concat([large,ok]);
  const rows=scanned(parts(stream,2));
  assert.deepEqual(rows,scanned(parts(stream,32768)));
  assert.deepEqual(rows[0],{ok:false,reason:"record exceeds limit",from:0,to:large.length,sha:digest(large)});
  assert.deepEqual(rows[1],{ok:true,fields:["small","中文"],from:large.length,to:stream.length,sha:digest(ok)});
  assert.throws(()=>render(["A".repeat(LIMIT)]),/exceeds/);
});

test("different readers retain independent body hashes and closing state",()=>{
  const first=render(["one","凸"]);
  const second=render(["two","凹"]);
  const x:Record[]=[],y:Record[]=[];
  const a=new Decoder(row=>x.push(row));
  const b=new Decoder(row=>y.push(row));
  a.push(first.subarray(0,4));
  b.push(second.subarray(0,5));
  b.finish();
  a.push(first.subarray(4));
  a.finish();
  assert.equal(x[0].ok,true);
  assert.equal(x[0].sha,digest(first));
  assert.equal(y[0].ok,false);
  assert.equal(y[0].sha,digest(second.subarray(0,5)));
  assert.throws(()=>a.push(Buffer.alloc(0)),/closed/);
});

test("complete next bundle survives invalid middle row and truncated previous bundle",()=>{
  const trial=run("First","Hill","H1",0,25);
  const lost=sheet("East","A",4,[trial]).subarray(0,-70);
  const sound=sheet("East","B",7,[run("Fresh","Hill","H1",3,25)]);
  const drawn=Buffer.concat([lost,Buffer.from("\n"),sound]);
  const all=parse("input",drawn,1);
  assert.deepEqual(all,parse("input",drawn,4096));
  assert.deepEqual(all.bundles.map(row=>row.accepted),[false,true]);
  assert.equal(all.bundles[0].lines.length,0);
  assert.equal(all.bundles[1].lines.length,1);
  const evidence=all.bundles[1].lines[0].evidence;
  assert.equal(evidence.file,"input");
  assert.equal(evidence.bundle,"B");
  assert.equal(evidence.publisher,"East");
  assert.equal(digest(drawn.subarray(evidence.from,evidence.to)),evidence.sha);
  assert.equal(all.hash,digest(drawn));
});

test("checksum, body count and opening shape are checked separately",()=>{
  const good=sheet("East","Batch",1,[run("Known","Hill","H1",10,20)]);
  const start=good.indexOf(Buffer.from("\nEND|"))+1;
  assert.ok(start>0);
  const first=good.subarray(0,start);
  const bad=Buffer.concat([render(["loose","row"]),first,render(["END","0","0".repeat(64)])]);
  const parsed=parse("mix",bad,5);
  assert.equal(parsed.loose.length,1);
  assert.equal(parsed.bundles[0].accepted,false);
  assert.deepEqual(parsed.bundles[0].faults.map(row=>row.why),["incorrect closing count","incorrect closing digest"]);
  assert.equal(parse("good",good,1).bundles[0].accepted,true);
  assert.throws(()=>pack({publisher:"East",code:"A",minute:0},[["BEGIN"]]),/inside body/);
  assert.deepEqual(decode("empty",[]).bundles,[]);
});
