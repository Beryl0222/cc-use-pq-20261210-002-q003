import { lex } from "../training/fields.js";
import { joinWindows,overlap,type Window } from "../training/policy.js";
import type { Inspection } from "./inspect.js";

function width(rows:Window[]) {
  return joinWindows(rows).reduce((n,row)=>n+row.end-row.start,0);
}

export function table(view:Inspection) {
  const scope={start:view.asked.start,end:view.asked.end};
  const total=scope.end-scope.start;
  const stations=view.stations.map(row=>{
    const coverage=width(row.intervals);
    const proof=new Map<string,Window[]>();
    for (const pair of row.pairs) for (const lane of [pair.left,pair.right]) {
      const spans=proof.get(lane)??[];
      spans.push({start:pair.start,end:pair.end});
      proof.set(lane,spans);
    }
    const summary=view.rules.stations.find(station=>station.id===row.station)!;
    const channels=summary.channels.map(channel=>{
      const recorded=view.calibration.calibrated.filter(decision=>decision.channel===channel.id &&
        decision.station===row.station && decision.decision.status==="eligible" && decision.certain)
        .flatMap(decision=>{
          const result=overlap(decision.certain!,scope);
          return result?[result]:[];
        });
      return {channel:channel.id,approvedWidth:width(recorded),
        selectedWidth:width(proof.get(channel.id)??[])};
    });
    return {station:row.station,clock:row.clock,calibration:row.calibration,coverage,
      uncovered:total-coverage,
      channels:channels.sort((a,b)=>lex(a.channel,b.channel)),
      uncertain:row.uncertain.map(item=>({name:item.name,channel:item.channel,
        local:item.local,possible:item.possible}))};
  });
  const weakest=stations.slice().sort((a,b)=>a.coverage-b.coverage||lex(a.station,b.station))[0];
  return {scope,cutoff:view.asked.cutoff,width:total,common:width(view.overall.shared),
    weakest:weakest.station,stations};
}
