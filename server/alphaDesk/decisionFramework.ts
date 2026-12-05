/** Research framework only. Nothing in this module authorizes signal emission. */
export const DECISION_WEIGHTS = {
  technical: .30, fundamental: .20, crossAsset: .15, regime: .10,
  momentum: .10, news: .10, divergence: .05,
} as const;
export type DecisionFactor = keyof typeof DECISION_WEIGHTS;
export type FactorEvidence = {
  score: number | null;
  source: string;
  observationAt: number | null;
  independenceGroup?: string;
};
const factorNames = Object.keys(DECISION_WEIGHTS) as DecisionFactor[];

export function provisionalBand(score:number) {
  const rounded=Math.round(Math.max(-100,Math.min(100,score)));
  return rounded>=60?"STRONG LONG":rounded>=25?"LONG":rounded<=-60?"STRONG SHORT":rounded<=-25?"SHORT":"WAIT / MONITOR";
}

export function evaluateDecisionFramework(
  evidence:Partial<Record<DecisionFactor,FactorEvidence>>,
  risk:{
    tp1RiskReward:number|null;liquidity:"NORMAL"|"THIN"|"HOLIDAY"|"UNAVAILABLE";
    upcomingHighImpactEvent:boolean|null;signalConfidence:number|null;
  },
) {
  const contributions: {factor:DecisionFactor;weight:number;score:number|null;contribution:number|null;reason:string;source:string|null}[]=[];
  const grouped=new Map<string,{factor:DecisionFactor;weight:number;score:number}[]>();
  let coverage=0;
  for(const factor of factorNames){
    const row=evidence[factor],weight=DECISION_WEIGHTS[factor];
    const valid=row?.score!=null&&Number.isFinite(row.score)&&row.score>=-100&&row.score<=100
      && typeof row.source==="string"&&row.source.length>0&&row.observationAt!=null&&Number.isFinite(row.observationAt)
      &&row.observationAt<=Date.now();
    contributions.push({factor,weight,score:valid?row!.score:null,contribution:valid?row!.score!*weight:null,
      reason:valid?"Observed research input; no win-probability interpretation.":"Unavailable; never replaced by neutral or renormalized away.",
      source:row?.source||null});
    if(valid){
      coverage+=weight;
      const group=row!.independenceGroup||factor;
      grouped.set(group,[...(grouped.get(group)||[]),{factor,weight,score:row!.score!}]);
    }
  }
  // A shared economic driver receives at most the largest member weight,
  // not a new independent vote for every correlated manifestation.
  let researchSum=0;
  const independenceAdjustments:string[]=[];
  for(const [group,rows] of grouped){
    const totalWeight=rows.reduce((s,r)=>s+r.weight,0);
    const effectiveWeight=Math.max(...rows.map(r=>r.weight));
    const score=rows.reduce((s,r)=>s+r.score*r.weight,0)/totalWeight;
    researchSum+=score*effectiveWeight;
    for(const member of rows){
      const contribution=contributions.find(row=>row.factor===member.factor)!;
      contribution.contribution=member.score*member.weight*effectiveWeight/totalWeight;
      if(rows.length>1)contribution.reason=`Shared ${group} driver: contribution discounted by ${(effectiveWeight/totalWeight).toFixed(3)} to avoid double-counting.`;
    }
    if(rows.length>1)independenceAdjustments.push(`${group}: ${rows.map(r=>r.factor).join(", ")} share weight ${effectiveWeight}; not independent confirmations.`);
  }
  const missing=contributions.filter(row=>row.score==null).map(row=>row.factor);
  const researchDirectionalScore=missing.length?null:Math.round(Math.max(-100,Math.min(100,researchSum)));
  const researchBand=researchDirectionalScore==null?null:provisionalBand(researchDirectionalScore);
  const blockers=[
    "Framework is not historically calibrated by asset class and regime; live activation is disabled.",
    ...(missing.length?[`Missing independent factors: ${missing.join(", ")}.`]:[]),
    ...(risk.tp1RiskReward==null||!Number.isFinite(risk.tp1RiskReward)?["TP1 risk/reward unavailable."]:risk.tp1RiskReward<1.2?["TP1 risk/reward is below 1.20."]:[]),
    ...(risk.liquidity==="UNAVAILABLE"?["Primary-venue liquidity calendar unavailable."]:[]),
    ...(risk.upcomingHighImpactEvent==null?["Asset-specific upcoming event risk unavailable."]:risk.upcomingHighImpactEvent?["High-impact event risk is present."]:[]),
  ];
  const holidayResearchBand=researchBand&&(risk.liquidity==="THIN"||risk.liquidity==="HOLIDAY")
    ?researchBand.replace("STRONG ",""):researchBand;
  return {
    mode:"research_only" as const,liveActivation:false,weights:DECISION_WEIGHTS,
    contributions,coveragePct:Math.round(coverage*100),missing,
    researchDirectionalScore,researchBand:holidayResearchBand,
    recommendation:"WAIT / MONITOR" as const,
    signalConfidence:risk.signalConfidence,
    independenceAdjustments,blockers,
    explanation:"A directional research score is not a probability. Missing factors withhold the score. Existing signal engine, entries and risk gates remain authoritative. No live composite signal is emitted.",
  };
}
