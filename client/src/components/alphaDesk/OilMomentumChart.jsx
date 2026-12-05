import React, { useMemo } from "react";
import {
  Bar, ComposedChart, CartesianGrid, Cell, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

const available = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const formatValue = value => available(value) ? `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 })} mb/d` : "Data Unavailable";
const toEpoch = row => {
  const period = String(row?.period || "");
  const date = new Date(/^\d{4}-\d{2}$/.test(period) ? `${period}-01T00:00:00Z` : period);
  return Number.isNaN(date.getTime()) ? NaN : date.getTime();
};
const dateLabel = value => new Date(value).toLocaleDateString(undefined, { year: "2-digit", month: "short", timeZone: "UTC" });
const positive = "#cf7569";
const negative = "#70b99e";
const uncertain = "#d4af37";

function HistoricalTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return <div className="oil-chart-tooltip">
    <strong>{dateLabel(label)}</strong>
    {payload.map(entry => <div key={entry.dataKey} style={{ color: entry.color || entry.fill }}>
      <span>{entry.name}</span><b>{formatValue(entry.value)}</b>
    </div>)}
  </div>;
}

function Legend() {
  return <div className="oil-momentum-legend" aria-label="Chart legend">
    <span><i className="balance" />Balance · mb/d</span>
    <span><i className="tightening" />Negative momentum · tightening</span>
    <span><i className="loosening" />Positive momentum · loosening</span>
    <span><i className="uncertain" />Zero / acceleration</span>
  </div>;
}

export default function OilMomentumChart({ rows = [], periodLabel = "selected period", showSupplyDemand = false }) {
  const chartRows = useMemo(() => rows.map(row => ({
    ...row,
    date: toEpoch(row),
    surplusMbd: available(row.balanceMbd) && Number(row.balanceMbd) > 0 ? Number(row.balanceMbd) : null,
    deficitMbd: available(row.balanceMbd) && Number(row.balanceMbd) < 0 ? Number(row.balanceMbd) : null,
    zeroBalanceMbd: available(row.balanceMbd) && Number(row.balanceMbd) === 0 ? 0 : null,
    tighteningMomentumMbd: available(row.momentumMbd) && Number(row.momentumMbd) < 0 ? Number(row.momentumMbd) : null,
    looseningMomentumMbd: available(row.momentumMbd) && Number(row.momentumMbd) > 0 ? Number(row.momentumMbd) : null,
    zeroMomentumMbd: available(row.momentumMbd) && Number(row.momentumMbd) === 0 ? 0 : null,
  })).filter(row => Number.isFinite(row.date)), [rows]);
  const plottedKeys = showSupplyDemand
    ? ["supplyMbd", "demandMbd", "balanceMbd"]
    : ["balanceMbd", "momentumMbd", "accelerationMbd"];
  const hasData = chartRows.some(row => plottedKeys.some(key => available(row[key])));
  const ticks = chartRows.length
    ? [...new Set([chartRows[0].date, chartRows[Math.floor((chartRows.length - 1) / 2)].date, chartRows.at(-1).date])]
    : [];

  if (!hasData) return <div className="oil-momentum-unavailable" role="status">
    <span>Data Unavailable</span>
    <small>No measured balance, momentum, or acceleration history exists for this period.</small>
  </div>;

  return <div className="oil-momentum-chart-wrap">
    {showSupplyDemand ? <div className="oil-momentum-legend">
      <span><i className="supply" />Supply · mb/d</span><span><i className="demand" />Demand · mb/d</span>
      <span><i className="loosening" />Surplus · positive</span><span><i className="tightening" />Deficit · negative</span>
      <span><i className="uncertain" />Zero balance</span>
    </div> : <Legend />}
    <div className="oil-chart oil-momentum-chart" role="img" aria-label={`${showSupplyDemand ? "Monthly oil supply, demand, and signed balance" : "Monthly oil balance, momentum, and acceleration"} in million barrels per day over ${periodLabel}`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={chartRows} margin={{ top: 9, right: 12, left: 2, bottom: 0 }}>
          <CartesianGrid stroke="#26231b" strokeDasharray="2 5" vertical={false} />
          <XAxis dataKey="date" type="number" scale="time" domain={["dataMin", "dataMax"]} ticks={ticks}
            tickFormatter={dateLabel} tick={{ fill: "#817966", fontSize: 9 }} axisLine={{ stroke: "#383121" }} tickLine={false} />
          <YAxis width={58} tick={{ fill: "#817966", fontSize: 9 }} axisLine={false} tickLine={false}
            tickFormatter={value => Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })} />
          <Tooltip content={<HistoricalTooltip />} />
          <ReferenceLine y={0} stroke={uncertain} strokeDasharray="3 4" />
          <Bar dataKey="surplusMbd" name="Balance · surplus" stackId="balance" fill={positive} maxBarSize={showSupplyDemand ? 8 : 12} isAnimationActive={false}>
            {chartRows.map(row => <Cell key={`surplus-${row.date}`} fill={positive} />)}
          </Bar>
          <Bar dataKey="deficitMbd" name="Balance · deficit" stackId="balance" fill={negative} maxBarSize={showSupplyDemand ? 8 : 12} isAnimationActive={false}>
            {chartRows.map(row => <Cell key={`deficit-${row.date}`} fill={negative} />)}
          </Bar>
          <Line type="linear" dataKey="zeroBalanceMbd" name="Balance · zero / uncertain" stroke={uncertain} strokeWidth={1}
            dot={{ r: 2, fill: uncertain, stroke: "#090909" }} activeDot={{ r: 3, fill: uncertain, stroke: "#090909" }}
            connectNulls={false} isAnimationActive={false} />
          {!showSupplyDemand && <>
            <Line type="linear" dataKey="tighteningMomentumMbd" name="Momentum · tightening" stroke={negative} strokeWidth={1.8}
              dot={false} activeDot={{ r: 3, fill: negative, stroke: "#090909" }} connectNulls={false} isAnimationActive={false} />
            <Line type="linear" dataKey="looseningMomentumMbd" name="Momentum · loosening" stroke={positive} strokeWidth={1.8}
              dot={false} activeDot={{ r: 3, fill: positive, stroke: "#090909" }} connectNulls={false} isAnimationActive={false} />
            <Line type="linear" dataKey="zeroMomentumMbd" name="Momentum · zero / uncertain" stroke={uncertain} strokeWidth={2}
              dot={{ r: 2, fill: uncertain, stroke: "#090909" }} activeDot={{ r: 3, fill: uncertain, stroke: "#090909" }} connectNulls={false} isAnimationActive={false} />
          </>}
          {!showSupplyDemand && <Line type="linear" dataKey="accelerationMbd" name="Acceleration" stroke={uncertain} strokeWidth={1.5}
            strokeDasharray="4 3" dot={false} activeDot={{ r: 3, fill: uncertain, stroke: "#090909" }} connectNulls={false} isAnimationActive={false} />}
          {showSupplyDemand && <>
            <Line type="linear" dataKey="supplyMbd" name="Supply" stroke="#d4af37" strokeWidth={1.7} dot={false} connectNulls={false} isAnimationActive={false} />
            <Line type="linear" dataKey="demandMbd" name="Demand" stroke="#65c8ae" strokeWidth={1.7} dot={false} connectNulls={false} isAnimationActive={false} />
          </>}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <p className="oil-momentum-chart-note">{showSupplyDemand ? "Balance bars preserve signed surplus / deficit around the zero line; supply and demand remain measured source series." : "Balance bars preserve signed surplus / deficit around zero."} Monthly observations only; null source fields remain gaps. Exact unit: million barrels per day (mb/d).</p>
  </div>;
}
