import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { load,publish,readJSON } from "./wire/files.js";
import { cited,calibrationProofs,issue,verify } from "./reports/archive.js";
import { compare } from "./reports/change.js";
import { clocks,inspect,preview,stationStatus,trace } from "./reports/inspect.js";
import { reserves } from "./reports/reserve.js";
import { calendar } from "./reports/calendar.js";
import { queue,receipt } from "./reports/handoff.js";
import { continuity } from "./reports/continuity.js";
import { table } from "./reports/coverage-table.js";
import { int } from "./training/fields.js";

const schema={
  policy:{type:"string"}, manifest:{type:"string"}, start:{type:"string"},end:{type:"string"},
  cutoff:{type:"string"},name:{type:"string"},width:{type:"string",default:"65536"},
  applications:{type:"string"},publisher:{type:"string"},reviewer:{type:"string"},
  station:{type:"string"},ref:{type:"string"},archive:{type:"string"},prior:{type:"string"},out:{type:"string"},
  clock:{type:"string"},
} as const;
type Choices=Partial<Record<keyof typeof schema,string>>;
const operations=["preview","station","trace","issue","verify","original","clocked","compare","reserves","queue","receipt","calendar","continuity","table","clocks"];

function required(args:Choices,key:keyof Choices) {
  const value=args[key];
  if (!value) throw new Error("missing --"+key);
  return value;
}

function print(value:unknown) {
  process.stdout.write(JSON.stringify(value,null,2)+"\n");
}

export async function start(input:string[]) {
  const [operation,...tail]=input;
  if (!operations.includes(operation)) throw new Error("operations: "+operations.join(", "));
  const {values}=parseArgs({args:tail,options:schema});
  if (operation==="compare") {
    print(compare(await readJSON(required(values,"prior")),await readJSON(required(values,"archive"))));
    return 0;
  }
  const sources=await load(required(values,"manifest"),int(values.width,"width",1,1048576));
  if (operation==="original") {
    const result=cited(await readJSON(required(values,"archive")),sources,required(values,"ref"));
    print(result);
    return result.length ? 0:3;
  }
  if (operation==="clocked") {
    print(calibrationProofs(await readJSON(required(values,"archive")),sources));
    return 0;
  }
  if (operation==="verify") {
    const result=verify(await readJSON(required(values,"archive")),sources);
    print(result);
    return result.verified ? 0:3;
  }
  const rules=await readJSON(required(values,"policy"));
  const view=inspect(rules,sources,{start:required(values,"start"),end:required(values,"end"),
    cutoff:required(values,"cutoff")});
  if (operation==="preview") {
    print(preview(view));
    return view.overall.best ? 0:2;
  }
  if (operation==="station") {
    print(stationStatus(view,required(values,"station")));
    return 0;
  }
  if (operation==="trace") {
    print(trace(view,required(values,"station"),required(values,"ref")));
    return 0;
  }
  if (operation==="clocks") {
    print(clocks(view,required(values,"station"),values.clock));
    return 0;
  }
  if (operation==="reserves") {
    print(reserves(view,view.asked));
    return 0;
  }
  if (operation==="queue") {
    print(queue(view,values.reviewer));
    return 0;
  }
  if (operation==="receipt") {
    print(receipt(view,required(values,"publisher")));
    return 0;
  }
  if (operation==="calendar") {
    print(calendar(view,await readJSON(required(values,"applications"))));
    return 0;
  }
  if (operation==="continuity") {
    print(continuity(view));
    return 0;
  }
  if (operation==="table") {
    print(table(view));
    return 0;
  }
  const result=issue(view,required(values,"name"));
  await publish(required(values,"out"),result);
  print({label:result.body.label,checksum:result.checksum,best:view.overall.best});
  return 0;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  start(process.argv.slice(2)).then(code=>process.exitCode=code).catch((error:unknown)=>{
    process.stderr.write((error instanceof Error?error.message:String(error))+"\n");
    process.exitCode=1;
  });
}
