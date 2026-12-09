import assert from "node:assert/strict";
import { test } from "node:test";
import { readRules,gaps,joinWindows } from "../src/training/policy.js";
import { inspect,preview,stationStatus,trace } from "../src/reports/inspect.js";
import { check,cancel,originalData,parse,query,rule,run,sample,sheet } from "./example.js";

test("separate issuer scope and checksum rules govern admissions",()=>{
  const sourced=sample(1);
  const forged=parse("fake",sheet("North","Outside",19,[run("Fake","Hill","H1",0,23)]));
  const unknown=parse("unknown",sheet("Guest","Open",19,[run("Unknown","Hill","H2",0,23)]));
  const complete=inspect(rule,[...sourced,forged,unknown],query);
  assert.equal(complete.book.trials.length,6);
  assert.equal(complete.book.decisions.find(row=>row.ref==="trial/Hill/Fake")?.result,"unauthorised");
  assert.equal(complete.book.sources.find(row=>row.file==="unknown")?.status,"unknown");
  assert.equal(complete.book.sources.some(row=>row.file==="amend"),false);
  assert.deepEqual(complete.overall.best,{start:12,end:35});
  assert.throws(()=>inspect(rule,[sourced[0],sourced[0]],query),/duplicate document/);
});

test("duplicate bundles stabilize provenance while competing bundles are quarantined",()=>{
  const data=sample(11);
  const [east]=originalData();
  const repeat=parse("zDuplicate",east.bytes);
  const good=inspect(rule,[repeat,...data],query);
  assert.equal(good.book.sources.find(row=>row.file==="zDuplicate")?.status,"duplicate");
  assert.equal(good.book.trials.find(row=>row.name==="HillOne")?.origin.file,"east");
  const opposite=parse("zOpposite",sheet("East","GroupE",10,[run("Broken","Hill","H1",0,10)]));
  const failed=inspect(rule,[opposite,repeat,...data],query);
  assert.equal(failed.book.sources.filter(row=>row.status==="competing").length,3);
  assert.equal(failed.book.trials.some(row=>row.name==="HillOne"),false);
  assert.equal(failed.overall.best,null);
  assert.ok(failed.book.trials.some(row=>row.name==="HillTwo"));
  assert.deepEqual(failed,inspect(rule,[...data,repeat,opposite],query));
});

test("new observations need an independent review of the exact frame",()=>{
  const files=sample(3);
  const old=inspect(rule,files,query);
  const trial=old.audit.decisions.find(row=>row.row.name==="HillTwo")!;
  assert.equal(trial.status,"eligible");
  const middle=inspect(rule,files,{...query,cutoff:28});
  const changed=middle.audit.decisions.find(row=>row.row.name==="HillTwo")!;
  assert.equal(changed.status,"pending");
  assert.deepEqual(changed.checks.map(row=>row.status),["wrong_frame"]);
  assert.deepEqual(middle.overall.best,{start:18,end:35});
  const latest=inspect(rule,files,{...query,cutoff:32});
  assert.deepEqual(latest.overall.best,old.overall.best);
  const then=latest.audit.decisions.find(row=>row.row.name==="HillTwo")!;
  assert.equal(then.row.revision,2);
  assert.deepEqual(then.evidence.map(row=>row.file),["amend","confirm"]);
  assert.equal(then.checks[0].row.trialRevision,2);
});

test("check authority, rejection, late receipt and cancellation are distinct",()=>{
  const data=sample();
  const trial=run("HillOne","Hill","H1",0,35);
  const wrong=parse("partner",sheet("Partner","Local",17,[check("Local",trial)]));
  const early=parse("early",sheet("Check","Before",8,[check("Premature",trial)]));
  const rejected=parse("denied",sheet("Check","Post",21,[check("Adverse",trial,"reject")]));
  const fixed=parse("resolved",sheet("Check","Withdraw",26,[cancel("review","Adverse","Hill")]));
  const current=inspect(rule,[...data,wrong,early,rejected,fixed],query);
  const one=current.audit.decisions.find(row=>row.row.name==="HillOne")!;
  assert.equal(one.status,"rejected");
  assert.deepEqual(one.checks.map(row=>row.status),["too_early","usable","same_team","usable"]);
  assert.deepEqual(one.evidence.map(row=>row.file),["east","signed","denied"]);
  const later=inspect(rule,[...data,wrong,early,rejected,fixed],{...query,cutoff:26});
  assert.equal(later.audit.decisions.find(row=>row.row.name==="HillOne")?.status,"eligible");
  assert.equal(later.book.decisions.find(row=>row.ref==="review/Hill/Adverse"&&row.rev===2)?.result,"cancelled");
});

test("partial overlap and common supply set do not establish a pair",()=>{
  const files=sample();
  const current=inspect(rule,files,query);
  const hill=stationStatus(current,"Hill");
  const river=stationStatus(current,"River");
  assert.deepEqual(hill.pairs.map(row=>[row.start,row.end,row.left,row.right]),[
    [5,25,"H1","H2"],[25,35,"H1","H3"],
  ]);
  assert.deepEqual(river.pairs.map(row=>[row.start,row.end,row.left,row.right]),[[12,45,"R1","R2"]]);
  assert.deepEqual(current.overall.unavailable,[{start:0,end:12},{start:35,end:50}]);
  const family=structuredClone(rule);
  family.stations[1].channels[0].household="Green";
  const sameSupply=inspect(family,files,query);
  assert.equal(sameSupply.stations[1].pairs.length,0);
  assert.equal(sameSupply.overall.best,null);
  assert.deepEqual(preview(sameSupply).reasons.map(row=>row.stations),[
    ["Hill","River"],["River"],["Hill","River"],
  ]);
});

test("revision conflict, future and scope do not replace confirmed trial",()=>{
  const data=sample();
  const a=parse("r1",sheet("East","R1",19,[run("HillOne","Hill","H1",0,35,2)]));
  const b=parse("r2",sheet("East","R2",19,[run("HillOne","Hill","H1",2,35,2)]));
  const gap=parse("gap",sheet("East","R3",20,[run("HillOne","Hill","H1",0,35,4)]));
  const absent=parse("gone",sheet("South","R5",20,[cancel("trial","Unknown","Hill",1)]));
  const view=inspect(rule,[...data,a,b,gap,absent],query);
  assert.equal(view.book.trials.find(row=>row.name==="HillOne")?.revision,1);
  assert.deepEqual(trace(view,"Hill","HillOne").history.map(row=>row.result),
    ["accepted","ambiguous","ambiguous","missing_revision"]);
  assert.equal(view.book.decisions.find(row=>row.ref==="trial/Hill/Unknown")?.result,"nothing_to_cancel");
  assert.throws(()=>trace(view,"Missing","HillOne"),/unknown station/);
});

test("half-open windows keep touching coverage and isolate real gaps",()=>{
  assert.deepEqual(joinWindows([{start:8,end:12},{start:2,end:8},{start:11,end:13},{start:17,end:20}]),
    [{start:2,end:13},{start:17,end:20}]);
  assert.deepEqual(gaps({start:7,end:19},[{start:2,end:9},{start:11,end:16},{start:17,end:20}]),
    [{start:9,end:11},{start:16,end:17}]);
  const invalid=structuredClone(rule);
  invalid.stations[0].channels[0].observer="Check";
  assert.throws(()=>readRules(invalid),/authorized observer/);
  assert.throws(()=>inspect(rule,sample(),{start:5,end:5,cutoff:25}),/out of bounds/);
});
