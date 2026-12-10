import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { readFile,rm,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest,render } from "../src/wire/notation.js";
import { fixture,sheet,run } from "./example.js";

const setup=await fixture();
const command=new URL("../src/cli.js",import.meta.url).pathname;
const invoke=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[command,...args],{encoding:"utf8"}));
const source=["--manifest",setup.manifest];
const scope=[...source,"--policy",setup.policy,"--start","0","--end","50"];
const first=join(setup.folder,"old.json");
const current=join(setup.folder,"new.json");
try {
  const earlier=invoke("issue",...scope,"--cutoff","25","--name","Early","--out",first,"--width","1");
  const later=invoke("issue",...scope,"--cutoff","28","--name","Interim","--out",current,"--width","17");
  assert.equal(earlier.best.start,12);
  assert.equal(later.best.start,18);
  for (const archive of [first,current]) {
    assert.equal(invoke("verify",...source,"--archive",archive,"--width","27").verified,true);
  }
  const compare=invoke("compare","--prior",first,"--archive",current);
  assert.deepEqual(compare.lostCoverage,[{start:12,end:18}]);
  const record=invoke("original",...source,"--archive",first,"--ref","HillTwo")[0];
  const raw=await readFile(join(setup.folder,"north.log"));
  assert.equal(digest(raw.subarray(record.evidence.from,record.evidence.to)),record.evidence.sha);
  const rough=sheet("East","Rough",18,[run("Omitted","Hill","H1",0,50)]).subarray(0,-10);
  const received=sheet("East","Receive",20,[run("Saved","Hill","H1",0,50)]);
  await writeFile(join(setup.folder,"mix.log"),Buffer.concat([rough,Buffer.from("\n"),received]));
  const revised=join(setup.folder,"rev.json");
  await writeFile(revised,JSON.stringify({sources:[
    ...setup.files.map(({label,file})=>({label,file})),{label:"mixed",file:"mix.log"},
  ]}));
  const damaged=invoke("preview","--manifest",revised,"--policy",setup.policy,"--start","0",
    "--end","50","--cutoff","25","--width","3");
  const actual=damaged.sources.filter((row:{file:string})=>row.file==="mixed");
  assert.deepEqual(actual.map((row:{status:string})=>row.status),["incomplete","ready"]);
  assert.equal(damaged.line.best.start,12);

  // Second desk: the same observations read through a clock whose offset is
  // only known to within a few minutes.
  const clockDir=setup.folder;
  const clockManifest=join(clockDir,"clock-sources.json");
  await writeFile(clockDir+"/clock-rules.json",JSON.stringify({
    event:"ClockTrack",requiredDuration:6,
    stations:[{id:"Hall",label:"钟厅",channels:[
      {id:"A1",household:"Red",observer:"East",clock:"Wall"},
      {id:"A2",household:"Blue",observer:"North",clock:"Wall"},
    ]}],
    publishers:[
      {id:"East",role:"observer",team:"Amber",stations:["Hall"]},
      {id:"North",role:"observer",team:"Night",stations:["Hall"]},
      {id:"Check",role:"reviewer",team:"Review",stations:["Hall"]},
    ],
  }));
  const eastRow=["TRIAL","First","1","Hall","A1","0","20","pass","观察"];
  const northRow=["TRIAL","Second","1","Hall","A2","0","20","pass","观察"];
  const clockBytes=(rows:string[][],publisher:string,code:string,minute:number)=>
    sheet(publisher,code,minute,rows);
  await Promise.all([
    writeFile(clockDir+"/cal.log",clockBytes([["CLOCK","C1","1","Hall","Wall","0","60","5","7","校对"]],
      "East","Cal",2)),
    writeFile(clockDir+"/east.log",clockBytes([eastRow],"East","E",10)),
    writeFile(clockDir+"/north.log",clockBytes([northRow],"North","N",11)),
    writeFile(clockDir+"/review.log",clockBytes([
      ["CHECK","R1","1","Hall","First","1","accept",digest(render(eastRow))],
      ["CHECK","R2","1","Hall","Second","1","accept",digest(render(northRow))],
    ],"Check","R",15)),
  ]);
  const manifest={sources:[
    {label:"cal",file:"cal.log"},{label:"east",file:"east.log"},
    {label:"north",file:"north.log"},{label:"review",file:"review.log"},
  ]};
  await writeFile(clockManifest,JSON.stringify(manifest));
  const clockScope=["--manifest",clockManifest,"--policy",clockDir+"/clock-rules.json",
    "--start","0","--end","50","--cutoff","30"];
  const clockArchive=join(setup.folder,"clocked.json");
  const issued=invoke("issue",...clockScope,"--name","Clocked","--out",clockArchive);
  assert.deepEqual(issued.best,{start:7,end:25});
  const clocked=invoke("clocked","--manifest",clockManifest,"--archive",clockArchive);
  assert.deepEqual(clocked.map((row:{name:string})=>row.name),["C1"]);
  // A later conflicting calibration arrives. The old archive and the original
  // bytes still stand on the calibration that was actually used.
  await writeFile(clockDir+"/late.log",clockBytes([["CLOCK","C9","1","Hall","Wall","0","60","1","2","后到"]],
    "East","Late",40));
  await writeFile(clockDir+"/manifest2.json",JSON.stringify({sources:[
    ...manifest.sources,{label:"late",file:"late.log"},
  ]}));
  assert.equal(invoke("verify","--manifest",clockDir+"/manifest2.json","--archive",clockArchive).verified,true);
  const again=invoke("original","--manifest",clockDir+"/manifest2.json","--archive",clockArchive,"--ref","First")[0];
  const eastRaw=await readFile(clockDir+"/east.log");
  assert.equal(digest(eastRaw.subarray(again.evidence.from,again.evidence.to)),again.evidence.sha);
  const held=spawnSync(process.execPath,[command,
    "preview","--manifest",clockDir+"/manifest2.json","--policy",clockDir+"/clock-rules.json",
    "--start","0","--end","50","--cutoff","45"],{encoding:"utf8"});
  assert.equal(held.status,2);
  const previewed=JSON.parse(held.stdout);
  assert.deepEqual(previewed.clocks[0].conflicts.map((row:{calibrations:string[]})=>row.calibrations),
    [["C1","C9"]]);

  console.log(JSON.stringify({first:earlier.label,second:later.label,verified:2,lost:compare.lostCoverage,
    source:record.evidence.file,acceptedBundles:actual.length,clockedBest:issued.best,
    clockedCalibrations:clocked.length}));
} finally {
  await rm(setup.folder,{recursive:true,force:true});
}
