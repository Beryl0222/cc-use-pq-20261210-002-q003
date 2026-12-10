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
      const recorded=view.audit.decisions.filter(decision=>decision.row.channel===channel.id &&
        decision.row.station===row.station && decision.status==="eligible")
        .flatMap(decision=>decision.placements
          .map(placed=>overlap(placed,scope))
          .filter((result):result is Window=>result!==null));
      return {channel:channel.id,approvedWidth:width(recorded),selectedWidth:width(proof.get(channel.id)??[])};
    });
    return {station:row.station,coverage,uncovered:total-coverage,channels:channels.sort((a,b)=>lex(a.channel,b.channel))};
  });
  const weakest=stations.slice().sort((a,b)=>a.coverage-b.coverage||lex(a.station,b.station))[0];
  return {scope,cutoff:view.asked.cutoff,width:total,common:width(view.overall.shared),
    weakest:weakest.station,stations};
}
