import React from "react";

const NA = "Data Unavailable";
const valid = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const show = value => value === null || value === undefined || value === "" ? NA
  : typeof value === "object" ? JSON.stringify(value) : String(value);
const formatDate = value => {
  if (!value) return NA;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? show(value) : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
const scheduledTime = event => event?.scheduledAt || event?.dateTime || event?.date || null;

export default function InstrumentResearchDetails({ instrument, events = [] }) {
  const framework = instrument?.framework || {};
  const liquidity = instrument?.liquidity || {};
  const contributions = Array.isArray(framework.contributions) ? framework.contributions : [];
  const missing = Array.isArray(framework.missing) ? framework.missing : [];
  const adjustments = Array.isArray(framework.independenceAdjustments) ? framework.independenceAdjustments : [];
  const blockers = Array.isArray(framework.blockers) ? framework.blockers : [];
  const upcomingEvents = events.filter(event => {
    const timestamp = scheduledTime(event);
    const parsed = timestamp ? new Date(timestamp).getTime() : NaN;
    return Number.isFinite(parsed) && parsed > Date.now();
  }).sort((left, right) => new Date(scheduledTime(left)).getTime() - new Date(scheduledTime(right)).getTime());
  const scoreComplete = framework.researchDirectionalScore !== null
    && framework.researchDirectionalScore !== undefined
    && missing.length === 0
    && contributions.length > 0
    && contributions.every(row => valid(row.score));

  return <section className="oil-research-details" aria-label={`${instrument?.symbol || "Instrument"} research-only details`}>
    <div className="oil-research-heading">
      <div><span>INSTRUMENT RESEARCH · NON-AUTHORITATIVE</span><strong>{instrument?.symbol || "Selected instrument"}</strong></div>
      <b>{framework.recommendation || "WAIT / MONITOR"}</b>
    </div>
    <div className="oil-research-callout" role="note">
      <strong>Not calibrated — no live composite recommendation</strong>
      <span>Research scores describe supplied evidence only. They do not authorize execution or replace original Alpha signals.</span>
    </div>
    <div className="oil-research-metrics">
      <div><span>Coverage</span><b>{valid(framework.coveragePct) ? `${Number(framework.coveragePct)}%` : NA}</b></div>
      <div><span>Research directional score</span><b>{scoreComplete && valid(framework.researchDirectionalScore) ? show(framework.researchDirectionalScore) : NA}</b></div>
      <div><span>Research band</span><b>{scoreComplete ? show(framework.researchBand) : NA}</b></div>
      <div><span>Signal confidence · original</span><b>{valid(instrument?.signalConfidence) ? `${Number(instrument.signalConfidence).toLocaleString(undefined, { maximumFractionDigits: 1 })}%` : NA}</b></div>
    </div>
    <div className="oil-research-liquidity">
      <span>LIQUIDITY CONTEXT · DISPLAY ONLY</span>
      <div><b>{show(liquidity.state)}</b><span>{show(liquidity.venue)}</span></div>
      <p>{show(liquidity.reason)}</p>
      <small>{liquidity.date ? `Calendar date ${show(liquidity.date)}` : "Calendar date unavailable"}
        {liquidity.holidayName ? ` · ${liquidity.holidayName}` : ""} · source {show(liquidity.source)}</small>
    </div>
    <div className="oil-research-grid">
      <div className="oil-research-list">
        <h4>Missing drivers</h4>
        {missing.length ? <ul>{missing.map(item => <li key={String(item)}>{show(item)}</li>)}</ul>
          : <p>{contributions.some(row => !valid(row.score)) ? "Unavailable contributions are withheld; no directional score is shown." : "No missing factor labels were supplied."}</p>}
      </div>
      <div className="oil-research-list">
        <h4>Independence adjustments</h4>
        {adjustments.length ? <ul>{adjustments.map((item, index) => <li key={`${item}-${index}`}>{show(item)}</li>)}</ul>
          : <p>{NA}</p>}
      </div>
    </div>
    <div className="oil-table-scroll">
      <table className="oil-research-table">
        <caption>Framework weights and source contributions · research-only, not calibrated</caption>
        <thead><tr><th scope="col">Factor</th><th scope="col">Weight</th><th scope="col">Observed score</th><th scope="col">Contribution</th><th scope="col">Reason / source</th></tr></thead>
        <tbody>{contributions.length ? contributions.map((row, index) => <tr key={`${row.factor || "factor"}-${index}`}>
          <th scope="row">{show(row.factor)}</th>
          <td>{valid(row.weight) ? `${(Number(row.weight) * (Number(row.weight) <= 1 ? 100 : 1)).toLocaleString(undefined, { maximumFractionDigits: 2 })}%` : NA}</td>
          <td>{valid(row.score) ? show(row.score) : NA}</td>
          <td>{valid(row.contribution) ? show(row.contribution) : NA}</td>
          <td>{[row.reason, row.source].filter(Boolean).map(show).join(" · ") || NA}</td>
        </tr>) : <tr><td colSpan="5">{NA} · framework contributions not supplied.</td></tr>}</tbody>
      </table>
    </div>
    <div className="oil-research-grid">
      <div className="oil-research-list"><h4>Fundamental signal</h4><p>{show(instrument?.fundamentalSignal)}</p></div>
      <div className="oil-research-list"><h4>News sentiment / momentum</h4>
        <p>Sentiment: {show(instrument?.newsSentiment)}</p><p>Momentum: {show(instrument?.newsMomentum)}</p>
      </div>
      <div className="oil-research-list"><h4>Cross-asset relationships</h4>
        {Array.isArray(instrument?.crossAssetRelationships) && instrument.crossAssetRelationships.length
          ? <ul>{instrument.crossAssetRelationships.map((row, index) => <li key={`${row.left || row.pair || "relationship"}-${index}`}>
            {show(row.left || row.pair)}{row.right ? ` / ${show(row.right)}` : ""}
            {row.windows ? ` · windows ${show(row.windows)}` : ""}
            {row.state ? ` · ${show(row.state)}` : ""}
          </li>)}</ul> : <p>{show(instrument?.crossAssetRelationships)}</p>}
      </div>
      <div className="oil-research-list"><h4>Market divergence</h4><p>{show(instrument?.marketDivergence)}</p></div>
    </div>
    {instrument?.explanation && <div className="oil-research-list"><h4>Research explanation / limitations</h4><p>{show(instrument.explanation)}</p></div>}
    {blockers.length > 0 && <div className="oil-research-list oil-research-blockers"><h4>Framework blockers</h4><ul>{blockers.map((item, index) => <li key={`${item}-${index}`}>{show(item)}</li>)}</ul></div>}
    <div className="oil-research-existing">
      <span>EXISTING TECHNICAL SIGNAL · UNCHANGED</span>
      <div><b>{show(instrument?.technicalSignal)}</b><small>Original direction {show(instrument?.direction)} · RSI 14 {show(instrument?.rsi14)} · ATR 14 {show(instrument?.atr14)}</small></div>
    </div>
    <div className="oil-research-list oil-research-events">
      <h4>Upcoming relevant event observations</h4>
      <p>{show(instrument?.economicEventRisk?.coverage)}</p>
      {upcomingEvents.length ? <div className="oil-table-scroll"><table className="oil-research-table">
        <thead><tr><th scope="col">Event</th><th scope="col">Scheduled source time</th><th scope="col">Impact</th><th scope="col">Actual · source field only</th><th scope="col">Source</th></tr></thead>
        <tbody>{upcomingEvents.map((event, index) => <tr key={event.id || `${scheduledTime(event)}-${index}`}>
          <th scope="row">{show(event.title || event.event || event.name)}</th><td>{formatDate(scheduledTime(event))}</td>
          <td>{show(event.impact || event.importance)}</td><td>{show(event.actual)}</td><td>{show(event.source)}</td>
        </tr>)}</tbody>
      </table></div> : <p>No upcoming relevant source event rows supplied. Empty matches do not establish absence of event risk.</p>}
    </div>
    {instrument?.symbol === "USDCAD" && <div className="oil-cad-context">
      <span>USDCAD + OIL CONTEXT · DISPLAYED SIDE BY SIDE, NOT INFERRED</span>
      {instrument.oilCadContext ? <>
        <div className="oil-research-metrics">
          <div><span>Oil fundamentals</span><b>{show(instrument.oilCadContext.oilFundamentalSignal)}</b></div>
          <div><span>Oil momentum</span><b>{show(instrument.oilCadContext.oilMomentum)}</b></div>
          <div><span>WTI original technical</span><b>{show(instrument.oilCadContext.wtiTechnicalSignal)}</b></div>
          <div><span>USDCAD original signal</span><b>{show(instrument.oilCadContext.usdcadTechnicalSignal)}</b></div>
        </div>
        <div className="oil-research-list"><h4>Measured WTI / USDCAD relationship windows</h4>
          {instrument.oilCadContext.measuredRelationship
            ? <pre>{JSON.stringify(instrument.oilCadContext.measuredRelationship, null, 2)}</pre> : <p>{NA}</p>}
          <p>{show(instrument.oilCadContext.confirmation)}</p>
          <small>No inverse CAD relationship or causal oil effect is inferred.</small>
        </div>
      </> : <p>{NA} · no oil/CAD research context supplied.</p>}
    </div>}
  </section>;
}
