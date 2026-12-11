import { mkdtemp,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode,pack } from "../src/wire/bundles.js";
import { digest,render } from "../src/wire/notation.js";
import type { Rules } from "../src/training/policy.js";

export const rule:Rules={
  event:"PaperTrack",
  requiredDuration:10,
  stations:[
    {id:"Hill",label:"纸山台",clock:null,channels:[
      {id:"H1",household:"Red",observer:"East"},
      {id:"H2",household:"Blue",observer:"North"},
      {id:"H3",household:"Green",observer:"South"},
    ]},
    {id:"River",label:"纸桥台",clock:null,channels:[
      {id:"R1",household:"Red",observer:"East"},
      {id:"R2",household:"Green",observer:"South"},
      {id:"R3",household:"Green",observer:"North"},
    ]},
  ],
  publishers:[
    {id:"East",role:"observer",team:"Amber",stations:["Hill","River"]},
    {id:"North",role:"observer",team:"Night",stations:["Hill","River"]},
    {id:"South",role:"observer",team:"Dawn",stations:["Hill","River"]},
    {id:"Check",role:"reviewer",team:"Review",stations:["Hill","River"]},
    {id:"Partner",role:"reviewer",team:"Amber",stations:["Hill"]},
  ],
};
export const query={start:0,end:50,cutoff:25};

export function clockedRule() {
  const copy=structuredClone(rule);
  copy.stations[0].clock="HillChrono";
  copy.stations[1].clock="RiverChrono";
  return copy;
}

export function rate(name:string,station:string,clock:string,
  localStart:number,localEnd:number,unifiedStart:number,unifiedEnd:number,
  drift=0,revision=1) {
  return ["RATE",name,String(revision),station,clock,
    String(localStart),String(localEnd),String(unifiedStart),String(unifiedEnd),String(drift)];
}

export function rateCancel(name:string,station:string,revision=2) {
  return ["CANCEL",name,String(revision),station,"rate","钟表校对撤回"];
}

export function run(name:string,place:string,channel:string,start:number,end:number,revision=1,outcome="pass",
  note='跨区\\接力 | 四号😀\n新行') {
  return ["TRIAL",name,String(revision),place,channel,String(start),String(end),outcome,note];
}

export function check(name:string,target:string[],verdict="accept",revision=1,proof=digest(render(target))) {
  return ["CHECK",name,String(revision),target[3],target[1],target[2],verdict,proof];
}

export function cancel(kind:string,name:string,station:string,revision=2) {
  return ["CANCEL",name,String(revision),station,kind,"更正交接"];
}

export function sheet(publisher:string,code:string,minute:number,rows:string[][]) {
  return pack({publisher,code,minute},rows);
}

export function parts(bytes:Buffer,width:number) {
  const groups:Buffer[]=[];
  for (let n=0;n<bytes.length;n+=width) groups.push(bytes.subarray(n,n+width));
  return groups;
}

export function parse(label:string,bytes:Buffer,width=21) {
  return decode(label,parts(bytes,width));
}

export function originalData() {
  const hillEast=run("HillOne","Hill","H1",0,35);
  const hillNorth=run("HillTwo","Hill","H2",5,25);
  const hillSouth=run("HillThree","Hill","H3",18,35);
  const riverEast=run("RiverOne","River","R1",0,45);
  const riverSouth=run("RiverTwo","River","R2",12,45);
  const riverNorth=run("RiverThree","River","R3",22,48);
  const westUpdate=run("HillTwo","Hill","H2",10,45,2);
  const checks=[hillEast,hillNorth,hillSouth,riverEast,riverSouth,riverNorth].map((r,n)=>check("Review"+n,r));
  const data=[
    ["east",sheet("East","GroupE",10,[hillEast,riverEast])],
    ["north",sheet("North","GroupN",12,[hillNorth,riverNorth])],
    ["south",sheet("South","GroupS",13,[hillSouth,riverSouth])],
    ["signed",sheet("Check","Final",15,checks)],
    ["amend",sheet("North","Amend",27,[westUpdate])],
    ["confirm",sheet("Check","Renew",31,[check("Review1",westUpdate,"accept",2)])],
  ] as const;
  return data.map(([label,bytes])=>({label,bytes,file:label+".log"}));
}

export function sample(width=31) {
  return originalData().map(({label,bytes})=>parse(label,bytes,width));
}

export async function fixture() {
  const folder=await mkdtemp(join(tmpdir(),"desk-paper-"));
  const policy=join(folder,"rules.json");
  const manifest=join(folder,"sources.json");
  const files=originalData();
  await Promise.all([
    writeFile(policy,JSON.stringify(rule)),
    writeFile(manifest,JSON.stringify({sources:files.map(({label,file})=>({label,file}))})),
    ...files.map(row=>writeFile(join(folder,row.file),row.bytes)),
  ]);
  return {folder,policy,manifest,files};
}
