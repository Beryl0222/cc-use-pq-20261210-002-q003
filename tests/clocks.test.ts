import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect,preview,stationStatus,trace } from "../src/reports/inspect.js";
import { issue,opened,verify,cited,calibrationProofs } from "../src/reports/archive.js";
import { continuity } from "../src/reports/continuity.js";
import { reserves } from "../src/reports/reserve.js";
import { table } from "../src/reports/coverage-table.js";
import { cancel,check,parse,query,rule,sheet } from "./example.js";

const clockedRule={
  event:"ClockTrack",
  requiredDuration:6,
  stations:[
    {id:"Hall",label:"钟厅",channels:[
      {id:"A1",household:"Red",observer:"East",clock:"Wall"},
      {id:"A2",household:"Blue",observer:"North",clock:"Wall"},
      {id:"A3",household:"Green",observer:"South",clock:"Wall"},
    ]},
  ],
  publishers:[
    {id:"East",role:"observer",team:"Amber",stations:["Hall"]},
    {id:"North",role:"observer",team:"Night",stations:["Hall"]},
    {id:"South",role:"observer",team:"Dawn",stations:["Hall"]},
    {id:"Check",role:"reviewer",team:"Review",stations:["Hall"]},
  ],
};
const scope={start:0,end:50,cutoff:30};

function clock(name:string,revision:number,from:number,to:number,low:number,high:number,
  place="Hall",which="Wall") {
  return ["CLOCK",name,String(revision),place,which,String(from),String(to),String(low),String(high),"校对"];
}

function trial(name:string,channel:string,start:number,end:number,clockName?:string) {
  const base=["TRIAL",name,"1","Hall",channel,String(start),String(end),"pass","观察"];
  if (clockName) base.push(clockName);
  return base;
}

function source(label:string,publisher:string,code:string,minute:number,rows:string[][],width=13) {
  return parse(label,sheet(publisher,code,minute,rows),width);
}

test("a narrow calibration trims only the uncertain edges of a signable period",()=>{
  // Wall clock reading is 5..7 ahead of the shared scale over the whole window.
  const calibration=source("cal","East","ClockSheet",3,[clock("C1",1,0,60,5,7)]);
  const early=source("early","East","Early",10,[trial("First","A1",0,20)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,20)]);
  const south=source("south","South","SouthPack",12,[trial("Third","A3",0,20)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
    check("R3",["TRIAL","Third","1","Hall","A3","0","20","pass","观察"]),
  ]);
  const files=[calibration,early,north,south,review];
  const view=inspect(clockedRule,files,scope);
  const hall=stationStatus(view,"Hall");
  // Start can be anywhere in [5,7] and the end anywhere in [25,27], so only
  // [7,25] is certain under every admitted offset.
  assert.deepEqual(hall.pairs.map(pair=>[pair.start,pair.end,pair.left,pair.right]),[
    [7,25,"A1","A2"],
  ]);
  assert.deepEqual(view.overall.best,{start:7,end:25});
  assert.deepEqual(table(view).stations[0].channels.map(row=>[row.channel,row.selectedWidth]),
    [["A1",18],["A2",18],["A3",0]]);
  assert.equal(continuity(view).continuous,true);
  // The recorded minutes and every intermediate range are still reported.
  assert.deepEqual(hall.trials[0].placements.map(row=>[row.recorded.start,row.recorded.end,
    row.startRange.start,row.startRange.end,row.endRange.start,row.endRange.end]),
    [[0,20,5,7,25,27]]);
});

test("losing calibration on one station leaves its certain stretch rather than the whole line",()=>{
  const calibration=source("cal","East","ClockSheet",3,[clock("C1",1,0,18,2,4)]);
  const early=source("early","East","Early",10,[trial("First","A1",0,20)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,20)]);
  const south=source("south","South","SouthPack",12,[trial("Third","A3",10,20)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
    check("R3",["TRIAL","Third","1","Hall","A3","10","20","pass","观察"]),
  ]);
  const view=inspect(clockedRule,[calibration,early,north,south,review],scope);
  // Calibration is valid only for readings up to 18 with offset 2..4. Readings
  // past 18 are not covered at all; the last covered reading 18 maps at most
  // to 20, so the certain stretch is [4,20].
  assert.deepEqual(view.overall.best,{start:4,end:20});
  const report=preview(view);
  assert.deepEqual(report.clocks[0].uncalibrated.map(row=>[row.from,row.to]),[[18,50]]);
});

test("two conflicting calibrations are not resolved by the later receipt",()=>{
  const first=source("first","East","FirstCal",3,[clock("C1",1,0,60,0,1)]);
  const later=source("later","East","LaterCal",20,[clock("C2",1,0,60,3,4)]);
  const early=source("early","East","Early",10,[trial("First","A1",0,20)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,20)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
  ]);
  const view=inspect(clockedRule,[first,later,early,north,review],scope);
  assert.equal(view.overall.best,null);
  const hall=preview(view).clocks[0];
  assert.deepEqual(hall.conflicts.map(row=>row.calibrations),[["C1","C2"]]);
  assert.deepEqual(hall.uncalibrated.map(row=>[row.from,row.to]),[[0,50]]);
});

test("an archive keeps the calibration it used and re-verifies after a newer calibration arrives",()=>{
  const base=[source("cal","East","ClockSheet",3,[clock("C1",1,0,60,5,7)]),
    source("early","East","Early",10,[trial("First","A1",0,20)]),
    source("north","North","NorthPack",11,[trial("Second","A2",0,20)]),
    source("review","Check","ReviewPack",15,[
      check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
      check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
    ])];
  const old=issue(inspect(clockedRule,base,scope),"Early");
  assert.deepEqual(old.body.line.best,{start:7,end:25});
  assert.deepEqual(old.body.calibrations.map(row=>[row.name,row.low,row.high]),[["C1",5,7]]);
  assert.equal(verify(old,base).verified,true);
  assert.equal(calibrationProofs(old,base)[0].line.fields[1],"C1");
  const shifted=[...base,source("shift","East","ShiftCal",40,[clock("C2",1,0,60,3,4)])];
  // A later conflicting calibration cannot rewrite the earlier report: verify
  // replays with the archived C1 and still matches byte for byte.
  assert.equal(verify(old,shifted).verified,true);
  assert.equal(cited(old,base,"First")[0].fields[1],"First");
});

test("clock coverage keeps recorded minutes apart from shared-scale certainty",()=>{
  assert.deepEqual(trial("X","A1",3,9,"Wall").slice(5),["3","9","pass","观察","Wall"]);
  const empty=source("bad","East","Bad",1,[["CLOCK","C1","1","Hall","Wall","0","0","1","2","校对"]]);
  assert.equal(inspect(clockedRule,[empty],scope).book.decisions[0].result,"invalid");
  const inverted=source("rev","East","Rev",1,[["CLOCK","C1","1","Hall","Wall","0","10","5","2","校对"]]);
  const bad=inspect(clockedRule,[inverted],scope).book.decisions[0];
  assert.equal(bad.result,"invalid");
  assert.match(bad.note??"",/inverted/);
});

test("separate calibrations keep a certain stretch on both sides of an uncalibrated gap",()=>{
  const across=source("across","East","Across",2,[
    clock("C1",1,0,10,1,2),
    clock("C2",1,30,60,4,5),
  ]);
  const early=source("early","East","Early",10,[trial("First","A1",0,40)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,40)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","40","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","40","pass","观察"]),
  ]);
  const view=inspect(clockedRule,[across,early,north,review],{...scope,cutoff:20});
  // Readings 0..10 with offsets 1..2 are certain on [2,11]; readings 30..40
  // with offsets 4..5 are certain on [35,44]. The gap is simply uncovered.
  assert.deepEqual(view.stations[0].intervals,[{start:2,end:11},{start:35,end:44}]);
  assert.deepEqual(preview(view).clocks[0].uncalibrated.map(row=>[row.from,row.to]),
    [[10,30]]);
  assert.deepEqual(view.overall.best,{start:2,end:11});
});

test("a calibration revision supersedes its predecessor but an old report still pins it",()=>{
  const one=source("cal1","East","CalOne",2,[clock("C1",1,0,60,1,2)]);
  const early=source("early","East","Early",10,[trial("First","A1",0,20)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,20)]);
  const review=source("review","Check","ReviewPack",13,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
  ]);
  const before=[one,early,north,review];
  const old=issue(inspect(clockedRule,before,{...scope,cutoff:14}),"Old");
  assert.deepEqual(old.body.line.best,{start:2,end:21});
  // Revision 2 of the same calibration record arrives with a wider range.
  const two=source("cal2","East","CalTwo",14,[clock("C1",2,0,60,3,4)]);
  const after=[...before,two];
  const view=inspect(clockedRule,after,{...scope,cutoff:30});
  assert.deepEqual(view.overall.best,{start:4,end:23});
  assert.deepEqual(old.body.calibrations.map(row=>row.revision),[1]);
  assert.equal(verify(old,after).verified,true);
  assert.equal(verify(issue(view,"New"),after).verified,true);
});

test("two clocks at one station pair on the shared scale, not on either reading",()=>{
  const split={
    ...clockedRule,
    stations:[{id:"Hall",label:"钟厅",channels:[
      {id:"A1",household:"Red",observer:"East",clock:"Wall"},
      {id:"A2",household:"Blue",observer:"North",clock:"Stand"},
    ]}],
  };
  const wall=source("wall","East","WallCal",2,[clock("C1",1,0,60,0,1,"Hall","Wall")]);
  const stand=source("stand","North","StandCal",3,[clock("C2",1,0,60,4,6,"Hall","Stand")]);
  const east=source("east","East","EastPack",10,[trial("First","A1",0,30)]);
  const north=source("north","North","NorthPack",11,[trial("Second","A2",0,30)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","30","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","30","pass","观察"]),
  ]);
  const view=inspect(split,[wall,stand,east,north,review],scope);
  // A1 covers [1,30] and A2 covers [6,34]; only [6,30] holds for both.
  assert.deepEqual(view.overall.best,{start:6,end:30});
});

test("two observers with equal station entitlement can conflict on one clock",()=>{
  const east=source("eastcal","East","EastCal",3,[clock("C1",1,0,60,0,1)]);
  const north=source("northcal","North","NorthCal",4,[clock("C2",1,0,60,2,3)]);
  const a=source("a","East","APack",10,[trial("First","A1",0,20)]);
  const b=source("b","North","BPack",11,[trial("Second","A2",0,20)]);
  const review=source("review","Check","ReviewPack",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察"]),
  ]);
  const view=inspect(clockedRule,[east,north,a,b,review],scope);
  // Overlapping validity, disjoint offset ranges: neither calibration wins.
  assert.equal(view.overall.best,null);
  assert.deepEqual(preview(view).clocks[0].conflicts.map(row=>row.calibrations),[["C1","C2"]]);
  // Cancelling one owner's conflicting calibration restores the other's window.
  const withdrawn=source("withdraw","North","Withdraw",20,[cancel("calibration","C2","Hall",2)]);
  const restored=inspect(clockedRule,[east,north,a,b,review,withdrawn],scope);
  // With C2 withdrawn only C1 [0,1] remains, so certainty is [1,20].
  assert.deepEqual(restored.overall.best,{start:1,end:20});
});

test("a trial can name its own clock when the channel leaves one out",()=>{
  const bare={
    ...clockedRule,
    stations:[{id:"Hall",label:"钟厅",channels:[
      {id:"A1",household:"Red",observer:"East"},
      {id:"A2",household:"Blue",observer:"North"},
    ]}],
  };
  const calibration=source("cal","East","Cal",3,[clock("C1",1,0,60,2,3)]);
  const a=source("a","East","A",10,[trial("First","A1",0,20,"Floor")]);
  const b=source("b","North","B",11,[trial("Second","A2",0,20,"Floor")]);
  const review=source("review","Check","Review",15,[
    check("R1",["TRIAL","First","1","Hall","A1","0","20","pass","观察","Floor"]),
    check("R2",["TRIAL","Second","1","Hall","A2","0","20","pass","观察","Floor"]),
  ]);
  const view=inspect(bare,[calibration,a,b,review],scope);
  // Calibration names "C1" on channel "Wall"; a trial naming an unknown clock
  // is not silently calibrated.
  assert.equal(view.overall.best,null);
  assert.ok(view.audit.decisions.every(row=>row.note));
});
