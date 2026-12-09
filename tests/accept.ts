import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile,rm,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../src/wire/notation.js";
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
  console.log(JSON.stringify({first:earlier.label,second:later.label,verified:2,lost:compare.lostCoverage,
    source:record.evidence.file,acceptedBundles:actual.length}));
} finally {
  await rm(setup.folder,{recursive:true,force:true});
}
