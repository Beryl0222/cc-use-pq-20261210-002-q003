import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync,spawnSync } from "node:child_process";
import { readFile,rm,symlink,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cited,issue,opened,ordered,verify } from "../src/reports/archive.js";
import { compare } from "../src/reports/change.js";
import { inspect } from "../src/reports/inspect.js";
import { reserves } from "../src/reports/reserve.js";
import { queue,receipt } from "../src/reports/handoff.js";
import { calendar } from "../src/reports/calendar.js";
import { continuity } from "../src/reports/continuity.js";
import { table } from "../src/reports/coverage-table.js";
import { digest } from "../src/wire/notation.js";
import { load,manifest,publish,readJSON } from "../src/wire/files.js";
import { fixture,parse,query,rule,sample,sheet } from "./example.js";

test("archives keep source ranges, settled qualification and independent time windows",()=>{
  const inputs=sample(1);
  const old=issue(inspect(rule,inputs,query),"Early");
  const second=issue(inspect(rule,inputs,{...query,cutoff:28}),"Interim");
  const late=issue(inspect(rule,inputs,{...query,cutoff:32}),"Later");
  assert.deepEqual(old.body.line.best,{start:12,end:35});
  assert.deepEqual(second.body.line.best,{start:18,end:35});
  assert.deepEqual(late.body.line.best,old.body.line.best);
  assert.equal(verify(old,inputs.slice().reverse()).verified,true);
  assert.equal(verify(second,inputs).verified,true);
  assert.equal(verify(late,inputs).verified,true);
  assert.equal(verify(late,inputs.slice(0,4)).verified,false);
  assert.deepEqual(old.body.references.filter(row=>row.publisher==="North").map(row=>row.file),["north"]);
  assert.deepEqual(late.body.references.filter(row=>row.publisher==="North").map(row=>row.file),["amend"]);
  const changes=compare(old,second);
  assert.deepEqual(changes.lostCoverage,[{start:12,end:18}]);
  assert.deepEqual(changes.newCoverage,[]);
  assert.ok(changes.evidence.left.some(row=>row.file==="north"));
  assert.throws(()=>compare(late,old),/successive reports/);
  assert.throws(()=>issue(inspect(rule,[],query),"Unavailable"),/no qualifying/);
});

test("an old trial is recoverable by exact offset and original fold digest",()=>{
  const input=sample();
  const report=issue(inspect(rule,input,query),"Early");
  const reference=cited(report,input,"HillTwo");
  assert.equal(reference.length,1);
  assert.equal(reference[0].fields[1],"HillTwo");
  assert.equal(reference[0].fields[8].includes("|"),true);
  const roll=opened(report).body.bundles.find(row=>row.file===reference[0].evidence.file)!;
  assert.equal(roll.code,"GroupN");
  assert.ok(reference[0].evidence.from>roll.from);
  assert.ok(reference[0].evidence.to<roll.to);
  assert.deepEqual(cited(report,input,"Spare"),[]);
  assert.throws(()=>cited(report,input.filter(row=>row.label!=="north"),"HillTwo"),/cannot be checked/);
  const duplicate=parse("more",sheet("Guest","Other",32,[]));
  assert.deepEqual(cited(report,[...input,duplicate],"HillTwo"),reference);
});

test("replay can flag a changed summary even with a recomputed checksum",()=>{
  const input=sample();
  const report=issue(inspect(rule,input,query),"Early");
  const changed=structuredClone(report);
  changed.body.line.best!.end=30;
  assert.throws(()=>opened(changed),/archive changed/);
  changed.checksum=digest(ordered(changed.body));
  const result=verify(changed,input);
  assert.equal(result.verified,false);
  assert.equal(result.field,"body.line.best.end");
  assert.equal(result.current,report.checksum);
  const damaged=structuredClone(report);
  damaged.body.references[0].from=0;
  damaged.checksum=digest(ordered(damaged.body));
  assert.throws(()=>opened(damaged),/outside its bundle/);
  assert.equal(ordered({b:1,a:[3,4]}),ordered({a:[3,4],b:1}));
});

test("three independent paths protect a short window against losing any one",()=>{
  const view=inspect(rule,sample(),query);
  const audit=reserves(view,view.asked);
  const hill=audit.stations.find(row=>row.station==="Hill")!;
  const river=audit.stations.find(row=>row.station==="River")!;
  assert.deepEqual(hill.stable,[{start:18,end:25}]);
  assert.deepEqual(hill.single,[{start:5,end:18},{start:25,end:35}]);
  assert.deepEqual(river.stable,[]);
  assert.deepEqual(river.single,[{start:12,end:45}]);
  const claimed=river.segments.find(row=>row.start===22)!;
  assert.deepEqual(claimed.choices.map(row=>row.lanes),[["R1","R2"],["R1","R3"]]);
  assert.deepEqual(claimed.noOptionAfterLoss,["R1"]);
  const single=hill.segments.find(row=>row.start===18)!;
  assert.equal(single.choices.length,3);
});

test("current review queue can show stale exact-version proofs without another issuer receipt",()=>{
  const data=sample();
  const view=inspect(rule,data,{...query,cutoff:28});
  const reviewing=queue(view,"Check");
  assert.deepEqual(reviewing.queue.map(row=>row.name),["HillTwo"]);
  assert.deepEqual(reviewing.queue[0].blockedBy.map(row=>row.status),["wrong_frame"]);
  assert.equal(reviewing.queue[0].revision,2);
  assert.deepEqual(queue(view,"Partner").queue.map(row=>row.name),["HillTwo"]);
  assert.equal(queue(inspect(rule,data,{...query,cutoff:32})).queue.length,0);
  assert.throws(()=>queue(view,"North"),/not registered/);
  const own=receipt(view,"North");
  assert.deepEqual(own.packs.map(pack=>pack.file),["amend","north"]);
  assert.deepEqual(own.submitted.map(row=>row.name),["HillTwo","RiverThree"]);
  assert.deepEqual(own.ownChecks,[]);
  assert.ok(own.decisions.every(row=>row.origin.publisher==="North"));
  const issued=receipt(view,"Check");
  assert.equal(issued.ownChecks.some(row=>row.status==="wrong_frame"),true);
  assert.equal(issued.submitted.length,0);
});

test("whole-line planning blocks overlap only for stations actually visited",()=>{
  const view=inspect(rule,sample(),query);
  const requests=[
    {id:"First",start:0,end:36,duration:8,stations:["River","Hill"]},
    {id:"RiverOnly",start:16,end:43,duration:10,stations:["River"]},
    {id:"Other",start:12,end:34,duration:10,stations:["Hill"]},
    {id:"Late",start:30,end:50,duration:8,stations:["River","Hill"]},
  ];
  const result=calendar(view,requests);
  assert.deepEqual(result.assignments.map(row=>row.allocated),[
    {start:12,end:20},{start:20,end:30},{start:20,end:30},null,
  ]);
  assert.ok(result.assignments[3].stationLimits.every(row=>row.windows[0].start===30));
  assert.deepEqual(result.usage.map(row=>row.windows),[[{start:12,end:30}],[{start:12,end:30}]]);
  assert.throws(()=>calendar(view,[requests[0],requests[0]]),/duplicate visit/);
  assert.throws(()=>calendar(view,[{...requests[0],stations:["Gone"]}]),/unknown requested station/);
});

test("handover report and coverage table agree across touching trials",()=>{
  const view=inspect(rule,sample(),query);
  const operations=continuity(view);
  assert.equal(operations.continuous,true);
  assert.equal(operations.period[0].switches,1);
  assert.deepEqual(operations.points.find(row=>row.reason==="handover"),{
    station:"Hill",at:25,left:["H1","H2"],right:["H1","H3"],inherited:["H1"],reason:"handover",
  });
  assert.equal(operations.period[0].proofCount,3);
  const summary=table(view);
  assert.equal(summary.width,50);
  assert.equal(summary.common,23);
  assert.equal(summary.weakest,"Hill");
  assert.deepEqual(summary.stations[0].channels.map(row=>[row.channel,row.approvedWidth,row.selectedWidth]),
    [["H1",35,30],["H2",20,20],["H3",17,10]]);
});

test("stable file loading and publication enforce isolated input and atomic single output",async t=>{
  const loc=await fixture();
  t.after(()=>rm(loc.folder,{recursive:true,force:true}));
  assert.deepEqual(await load(loc.manifest,1),sample(2048));
  assert.throws(()=>manifest({sources:[{label:"bad",file:"../else"}]}),/relative/);
  assert.throws(()=>manifest({sources:[{label:"same",file:"a"},{label:"same",file:"b"}]}),/duplicate/);
  const out=join(loc.folder,"archive.json");
  const attempts=await Promise.allSettled([publish(out,{winning:"A"}),publish(out,{winning:"B"})]);
  assert.equal(attempts.filter(row=>row.status==="fulfilled").length,1);
  const actual=await readJSON(out) as {winning:string};
  assert.ok(["A","B"].includes(actual.winning));
  await assert.rejects(()=>publish(out,{winning:"C"}),/EEXIST/);
  assert.deepEqual(await readJSON(out),actual);
  const escape=loc.folder+"-escape";
  await writeFile(escape,"not an input");
  t.after(()=>rm(escape,{force:true}));
  await symlink(escape,join(loc.folder,"foreign.log"));
  const bad=join(loc.folder,"manifest-bad.json");
  await writeFile(bad,JSON.stringify({sources:[{label:"outer",file:"foreign.log"}]}));
  await assert.rejects(()=>load(bad,1),/outside/);
});

test("CLI issues, queries, verifies and never overwrites a prior report",async t=>{
  const loc=await fixture();
  t.after(()=>rm(loc.folder,{recursive:true,force:true}));
  const cmd=new URL("../src/cli.js",import.meta.url).pathname;
  const args=["--manifest",loc.manifest,"--policy",loc.policy,"--start","0","--end","50","--cutoff","25"];
  const invoke=(...tail:string[])=>JSON.parse(execFileSync(process.execPath,[cmd,...tail],{encoding:"utf8"}));
  const old=join(loc.folder,"early.json");
  assert.equal(invoke("preview",...args,"--width","1").line.best.start,12);
  assert.equal(invoke("station",...args,"--station","Hill").pairs.length,2);
  assert.equal(invoke("receipt",...args,"--publisher","North").submitted.length,2);
  assert.equal(invoke("queue",...args).queue.length,0);
  assert.equal(invoke("continuity",...args).continuous,true);
  const release=invoke("issue",...args,"--out",old,"--name","Early");
  assert.match(release.checksum,/^[a-f0-9]{64}$/);
  const raw=await readFile(old);
  assert.equal(invoke("verify","--manifest",loc.manifest,"--archive",old).verified,true);
  assert.equal(invoke("original","--manifest",loc.manifest,"--archive",old,"--ref","HillTwo")[0].fields[1],"HillTwo");
  const collision=spawnSync(process.execPath,[cmd,"issue",...args,"--out",old,"--name","Later"]);
  assert.equal(collision.status,1);
  assert.deepEqual(await readFile(old),raw);
  const short=spawnSync(process.execPath,[cmd,"preview",...args.slice(0,-1),"9"]);
  assert.equal(short.status,2);
  assert.equal(JSON.parse(short.stdout.toString()).line.best,null);
});
