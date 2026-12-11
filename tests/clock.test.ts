import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect,preview,stationStatus,trace } from "../src/reports/inspect.js";
import { issue,verify,cited } from "../src/reports/archive.js";
import { buildRegistry,project,type Rate } from "../src/training/clock.js";
import { parseEntry } from "../src/training/entries.js";
import { clockedRule,parse,query,rate,rateCancel,sample,sheet } from "./example.js";

function withRates(extra:Buffer,width=7) {
  const base=sample(width);
  return [...base,parse("rates",extra,width)];
}

test("a tight calibration narrows the signable window on the unified scale",()=>{
  const rules=clockedRule();
  const hillRate=rate("HillRate","Hill","HillChrono",0,40,1,42);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const docs=withRates(sheet("Check","ClockSheets",14,[hillRate,riverRate]));
  const view=inspect(rules,docs,query);
  // constant offset in [1,2]: every local minute is only known to within a one-minute band
  assert.deepEqual(view.overall.best,{start:13,end:36});
  const hill=stationStatus(view,"Hill");
  assert.equal(hill.clock.calibration,"calibrated");
  assert.deepEqual(hill.intervals.map(row=>[row.start,row.end]),[[7,36]]);
  const projection=trace(view,"Hill","HillOne").projection[0];
  assert.deepEqual(projection.certain,{start:2,end:36});
  assert.deepEqual(projection.possible,{start:1,end:37});
  const river=stationStatus(view,"River");
  assert.deepEqual(river.intervals.map(row=>[row.start,row.end]),[[13,45]]);
  assert.equal(preview(view).clocks.find(row=>row.station==="Hill")?.rates.length,1);
});

test("conflicting equal-authority calibrations intersect instead of overwriting",()=>{
  const rules=clockedRule();
  const first=rate("HillRate","Hill","HillChrono",0,40,1,42);
  const second=rate("HillRate2","Hill","HillChrono",0,40,2,43);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const docs=withRates(sheet("Check","ClockSheets",14,[first,second,riverRate]));
  const view=inspect(rules,docs,query);
  // offsets intersect pointwise: only local+2 survives across the full window
  assert.deepEqual(view.overall.best,{start:13,end:37});
  const hill=view.stations.find(row=>row.station==="Hill")!;
  const one=view.calibration.calibrated.find(row=>row.name==="HillOne")!;
  assert.deepEqual(one.certain,{start:2,end:37});
  assert.equal(hill.uncertain.length,0);
  assert.equal(view.calibration.registry.conflicts.length,0);
});

test("an infeasible conflict leaves only the still-certain intervals, never voids the station",()=>{
  const rules=clockedRule();
  const first=rate("HillRate","Hill","HillChrono",0,40,1,42);
  const opposite=rate("HillClash","Hill","HillChrono",0,40,8,49);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const docs=withRates(sheet("Check","ClockSheets",14,[first,opposite,riverRate]));
  const view=inspect(rules,docs,query);
  const hill=view.stations.find(row=>row.station==="Hill")!;
  assert.ok(hill.uncertain.length>0);
  assert.deepEqual(hill.uncertain.map(row=>row.name).sort(),
    ["HillOne","HillThree","HillTwo"]);
  // River remains independently established, so its station view is not voided
  const river=view.stations.find(row=>row.station==="River")!;
  assert.deepEqual(river.intervals.map(row=>[row.start,row.end]),[[13,45]]);
  assert.equal(view.overall.best,null);
  assert.equal(view.calibration.registry.conflicts.some(row=>row.reason==="infeasible"),true);
});

test("partial calibration coverage keeps the covered sub-interval and flags the rest",()=>{
  const rules=clockedRule();
  // Hill clock is only calibrated for local minutes 18..35
  const hillRate=rate("HillPart","Hill","HillChrono",18,35,19,37);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const docs=withRates(sheet("Check","ClockSheets",14,[hillRate,riverRate]));
  const view=inspect(rules,docs,query);
  const hill=view.stations.find(row=>row.station==="Hill")!;
  // trials extending outside the calibrated local span are not inventable
  assert.deepEqual(hill.uncertain.map(row=>row.name).sort(),["HillOne","HillTwo"]);
  const three=view.calibration.calibrated.find(row=>row.name==="HillThree")!;
  assert.deepEqual(three.certain,{start:20,end:36});
  // only one lane is projectable on Hill, so no independent pair can be signed there
  assert.deepEqual(hill.intervals,[]);
  assert.equal(view.overall.best,null);
});

test("later calibration arrivals cannot change an already archived report or its bytes",()=>{
  const rules=clockedRule();
  const hillRate=rate("HillRate","Hill","HillChrono",0,40,1,42);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const earlyDocs=withRates(sheet("Check","ClockSheets",14,[hillRate,riverRate]));
  const first=issue(inspect(rules,earlyDocs,query),"CalibEarly");
  assert.equal(verify(first,earlyDocs).verified,true);
  // A conflicting later sheet arrives after the first archive's cutoff
  const later=rate("HillClash","Hill","HillChrono",0,40,8,49,0,1);
  const withLater=[...earlyDocs,parse("later",sheet("Check","ClockLater",40,[later]))];
  // The old archive still recomputes byte-identically under its own cutoff
  assert.equal(verify(first,earlyDocs).verified,true);
  const reissued=issue(inspect(rules,earlyDocs,query),"CalibEarly");
  assert.equal(reissued.checksum,first.checksum);
  // And the calibration sheet itself is retrievable by exact byte range
  const found=cited(first,earlyDocs,"HillRate");
  assert.equal(found.length,1);
  assert.equal(found[0].fields[0],"RATE");
  assert.equal(found[0].fields[4],"HillChrono");
  // the archive registers the calibration evidence and the bundle that encloses it
  assert.equal(first.body.calibrations.some(row=>row.publisher==="Check"),true);
  assert.ok(first.body.bundles.some(row=>
    row.from<first.body.calibrations[0].from && row.to>first.body.calibrations[0].to));
  // The newer view is degraded, but the later document never rewrites history
  const degraded=inspect(rules,withLater,{...query,cutoff:45});
  assert.equal(degraded.overall.best,null);
});

test("calibration sheets follow revision, cancellation and authority rules",()=>{
  const rules=clockedRule();
  const first=rate("HillRate","Hill","HillChrono",0,40,1,42,0,1);
  const revision=rate("HillRate","Hill","HillChrono",0,40,2,43,0,2);
  const withdrawal=rateCancel("HillRate","Hill",3);
  const docs=withRates(sheet("Check","ClockLife",14,[first,revision,withdrawal]));
  const view=inspect(rules,docs,query);
  const history=view.book.decisions.filter(row=>row.ref==="rate/Hill/HillRate")
    .map(row=>row.result);
  assert.deepEqual(history,["accepted","updated","cancelled"]);
  // once withdrawn, no live calibration remains and the station falls back to uncertain
  const hill=view.stations.find(row=>row.station==="Hill")!;
  assert.equal(hill.uncertain.length,3);
  // an observer cannot file a calibration; only reviewers manage the clock
  const forged=parse("forged",sheet("East","RateForgery",15,
    [rate("Forged","Hill","HillChrono",0,40,1,42)]));
  const denied=inspect(rules,[...docs,forged],query);
  assert.equal(denied.book.decisions.some(row=>row.note==="not a calibration publisher"),true);
});

test("the declared drift budget further shrinks the certain window, not the possible one",()=>{
  const rules=clockedRule();
  const tight=rate("HillTight","Hill","HillChrono",0,40,1,42,0);
  const loose=rate("HillLoose","Hill","HillChrono",0,40,1,42,2);
  const riverRate=rate("RiverRate","River","RiverChrono",0,50,0,51);
  const tightView=inspect(rules,withRates(sheet("Check","A",14,[tight,riverRate])),query);
  const looseView=inspect(rules,withRates(sheet("Check","B",14,[loose,riverRate])),query);
  const tightOne=tightView.calibration.calibrated.find(row=>row.name==="HillOne")!;
  const looseOne=looseView.calibration.calibrated.find(row=>row.name==="HillOne")!;
  // possible span is driven only by the offset bounds and stays identical
  assert.deepEqual(tightOne.possible,looseOne.possible);
  // drift eats two minutes from each side of the certain window
  assert.deepEqual(tightOne.certain,{start:2,end:36});
  assert.deepEqual(looseOne.certain,{start:4,end:34});
});

function toRate(rows:string[][],minute:number):Rate[] {
  const doc=parse("synthetic",sheet("Check","Synth",minute,rows),3);
  const bundle=doc.bundles.find(row=>row.accepted)!;
  return bundle.lines.map(line=>parseEntry(line,minute)) as Rate[];
}

test("projection math intersects bounds pointwise across overlapping sheets",()=>{
  const rules=clockedRule();
  const hill=rules.stations[0];
  // sheet A: local [0,20) maps into unified [0,22); sheet B: local [10,30) -> [12,32)
  const rates=toRate([
    rate("A","Hill","HillChrono",0,20,0,22),
    rate("B","Hill","HillChrono",10,30,12,32),
  ],5);
  const registry=buildRegistry(rules,rates);
  // inside A only: local [5,9) -> unified [5,11)
  assert.deepEqual(project(registry,hill,{start:5,end:9}).possible,{start:5,end:11});
  // inside the overlap [10,20) the offset bounds intersect
  const overlap=project(registry,hill,{start:10,end:20});
  assert.ok(overlap.certain);
  assert.ok(overlap.certain!.start>=12);
  // B alone covers local [20,30)
  const tail=project(registry,hill,{start:20,end:30});
  assert.deepEqual(tail.certain,{start:22,end:32});
  // a window outside every sheet is not inventable
  assert.equal(project(registry,hill,{start:31,end:40}).certain,null);
  // no sheets at all: a calibrated clock cannot project, an identity clock still does
  const empty=buildRegistry(rules,[]);
  assert.equal(project(empty,hill,{start:5,end:15}).certain,null);
  const identityRules=structuredClone(rules);
  identityRules.stations[0].clock=null;
  const identityRegistry=buildRegistry(identityRules,[]);
  assert.deepEqual(
    project(identityRegistry,identityRules.stations[0],{start:5,end:15}).certain,
    {start:5,end:15});
});
