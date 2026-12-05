import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../../lib/apiClient";
import OilMomentumChart from "./OilMomentumChart";
import InstrumentResearchDetails from "./InstrumentResearchDetails";
import OilObservationAlerts from "./OilObservationAlerts";
import "./OilIntelligence.css";
import {
  CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

const NA = "Data Unavailable";
const PERIODS = [
  { id: "3m", label: "3M", months: 3 }, { id: "6m", label: "6M", months: 6 },
  { id: "1y", label: "1Y", months: 12 }, { id: "3y", label: "3Y", months: 36 },
  { id: "5y", label: "5Y", months: 60 }, { id: "max", label: "MAX", months: Infinity },
];
const valid = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const fmt = (value, digits = 2) => valid(value)
  ? Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  : NA;
const time = value => {
  if (value === null || value === undefined || value === "") return NA;
  const date = valid(value) ? new Date(Number(value)) : new Date(value);
  return Number.isNaN(date.getTime()) ? NA : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
const unknown = value => value === null || value === undefined || value === "" ? NA
  : typeof value === "object" ? JSON.stringify(value) : value;
const dateEpoch = (date, period) => {
  if (valid(date)) return Number(date);
  const raw = period || date;
  const parsed = new Date(/^\d{4}-\d{2}$/.test(String(raw)) ? `${raw}-01T00:00:00Z` : raw);
  return Number.isNaN(parsed.getTime()) ? NaN : parsed.getTime();
};
const fmtDate = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || NA) : date.toLocaleDateString(undefined, { year: "2-digit", month: "short", day: "numeric", timeZone: "UTC" });
};
const list = value => Array.isArray(value) ? value : [];
const readable = value => Array.isArray(value) ? value.map(readable).join(", ")
  : value && typeof value === "object" ? Object.entries(value).map(([key, item]) => `${key}: ${readable(item)}`).join(" · ")
    : unknown(value);
const compactObject = object => {
  if (Array.isArray(object)) return object.map(readable).join(" · ");
  if (typeof object === "string") return object;
  if (!object || typeof object !== "object") return unknown(object);
  return Object.entries(object).slice(0, 8).map(([key, value]) => `${key}: ${readable(value)}`).join(" · ");
};
const hasValue = value => Array.isArray(value) ? value.length > 0
  : value && typeof value === "object" ? Object.keys(value).length > 0 : value !== null && value !== undefined && value !== "";
function renderEntries(value) {
  if (Array.isArray(value)) return value.length ? <ul>{value.map((item, index) => <li key={index}>{typeof item === "object" ? JSON.stringify(item) : String(item)}</li>)}</ul> : <span>{NA}</span>;
  if (value && typeof value === "object") return <ul>{Object.entries(value).map(([key, item]) => <li key={key}><b>{key}:</b> {typeof item === "object" ? JSON.stringify(item) : unknown(item)}</li>)}</ul>;
  return <span>{unknown(value)}</span>;
}

function Panel({ number, title, children, className = "" }) {
  return <section className={`oil-panel ${className}`}>
    <header className="oil-panel-head"><span className="oil-index">{number}</span><h3>{title}</h3></header>
    {children}
  </section>;
}

function Unknown({ children = "No verified observations are available for this field." }) {
  return <div className="oil-unknown"><span className="oil-unknown-mark">—</span><span>{children}</span></div>;
}

function Fact({ label, value, detail }) {
  return <div className="oil-fact"><span>{label}</span><strong>{value ?? NA}</strong>{detail && <small>{detail}</small>}</div>;
}

function Meta({ observation, retrieved, frequency, source }) {
  return <div className="oil-meta">
    <span>OBSERVED <b>{unknown(observation)}</b></span>
    <span>RETRIEVED <b>{unknown(retrieved)}</b></span>
    <span>FREQUENCY <b>{unknown(frequency)}</b></span>
    <span>SOURCE <b>{unknown(source)}</b></span>
  </div>;
}

function HistoryChart({ rows, lines, unit, label }) {
  if (!rows.length) return <Unknown>{label || "Historical observations unavailable; no values are inferred."}</Unknown>;
  const dates = rows.map(row => dateEpoch(row.date, row.period)).filter(Number.isFinite);
  if (!dates.length) return <Unknown>Historical observations do not contain usable dates.</Unknown>;
  const ticks = [dates[0], dates[Math.floor((dates.length - 1) / 2)], dates.at(-1)];
  return <div className="oil-chart" role="img" aria-label={`${label || "Oil history"} chart, units ${unit}`}>
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={rows} margin={{ top: 9, right: 12, left: 2, bottom: 0 }}>
        <CartesianGrid stroke="#26231b" strokeDasharray="2 5" vertical={false} />
        <XAxis dataKey="date" type="number" scale="time" domain={["dataMin", "dataMax"]} ticks={ticks}
          tickFormatter={value => fmtDate(value)} tick={{ fill: "#817966", fontSize: 9 }} axisLine={{ stroke: "#383121" }} tickLine={false} />
        <YAxis width={55} tick={{ fill: "#817966", fontSize: 9 }} axisLine={false} tickLine={false}
          tickFormatter={value => Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })} />
        <Tooltip
          labelFormatter={value => fmtDate(value)}
          formatter={(value, name) => [valid(value) ? `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}` : NA, name]}
          contentStyle={{ background: "#0b0a08", border: "1px solid #40371f", color: "#e7e2d5", fontSize: 10 }}
          labelStyle={{ color: "#d4af37" }}
        />
        {lines.map(line => <Line key={line.key} type="linear" dataKey={line.key} name={line.label} stroke={line.color}
          strokeWidth={1.7} dot={false} activeDot={{ r: 3, fill: line.color, stroke: "#0b0a08" }} connectNulls={false} />)}
        {lines.some(line => line.key === "balanceMbd") && <ReferenceLine y={0} stroke="#615b4c" strokeDasharray="3 4" />}
      </LineChart>
    </ResponsiveContainer>
  </div>;
}

export default function OilIntelligence() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrievedAt, setRetrievedAt] = useState(null);
  const [period, setPeriod] = useState("1y");
  const [selectedInstrument, setSelectedInstrument] = useState("WTI");
  const [aiText, setAiText] = useState("");
  const [aiError, setAiError] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const requestRef = useRef(null);
  const aiControllerRef = useRef(null);
  const activeRef = useRef(true);

  const load = useCallback(async (initial = false) => {
    if (requestRef.current) return requestRef.current.promise;
    const controller = new AbortController();
    const request = { controller, promise: null };
    request.promise = (async () => {
      if (initial && activeRef.current) setLoading(true);
      try {
        const response = await apiFetch("/api/alpha-desk/oil-intelligence", {
          method: "GET", credentials: "include", signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Oil intelligence request failed (${response.status})`);
        const payload = await response.json();
        if (!payload || typeof payload !== "object") throw new Error("Oil intelligence response was invalid");
        if (activeRef.current) {
          setData(payload);
          setRetrievedAt(Date.now());
          setError("");
        }
      } catch (requestError) {
        if (requestError?.name !== "AbortError" && activeRef.current) {
          setError(requestError?.message || "Oil intelligence could not be refreshed.");
        }
      } finally {
        if (requestRef.current === request) requestRef.current = null;
        if (activeRef.current) setLoading(false);
      }
    })();
    requestRef.current = request;
    return request.promise;
  }, []);

  useEffect(() => {
    activeRef.current = true;
    load(true);
    const interval = window.setInterval(() => load(false), 15 * 60_000);
    return () => {
      activeRef.current = false;
      window.clearInterval(interval);
      requestRef.current?.controller.abort();
      requestRef.current = null;
      aiControllerRef.current?.abort();
    };
  }, [load]);

  const inventory = data?.inventories || {};
  const global = data?.publicEiaGlobalOil || {};
  const opecProduction = data?.opecProduction || {};
  const historyRange = PERIODS.find(item => item.id === period)?.months ?? 12;
  const inventoryHistory = useMemo(() => {
    const rows = list(inventory.historical).filter(point => point?.date && valid(point?.thousandBarrels));
    const cutoff = historyRange === Infinity ? -Infinity : Date.now() - historyRange * 30.4375 * 24 * 60 * 60_000;
    return rows.filter(point => new Date(`${point.date}T00:00:00Z`).getTime() >= cutoff)
      .map(point => ({ ...point, date: new Date(`${point.date}T00:00:00Z`).getTime() }));
  }, [inventory.historical, historyRange]);
  const globalHistory = useMemo(() => list(global.history)
    .filter(row => row?.period && ["supplyMbd", "demandMbd", "balanceMbd", "momentumMbd", "accelerationMbd"].some(key => valid(row[key])))
    .map(row => ({ ...row, date: dateEpoch(null, row.period) }))
    .filter(row => Number.isFinite(row.date))
    .filter(row => row.date >= (historyRange === Infinity ? -Infinity : Date.now() - historyRange * 30.4375 * 24 * 60 * 60_000)), [global.history, historyRange]);
  const opecHistory = useMemo(() => {
    const cutoff = historyRange === Infinity ? -Infinity : Date.now() - historyRange * 30.4375 * 24 * 60 * 60_000;
    return list(opecProduction.history)
      .filter(row => row?.period && valid(row.productionMbd))
      .map(row => ({ ...row, date: dateEpoch(null, row.period) }))
      .filter(row => Number.isFinite(row.date) && row.date >= cutoff);
  }, [opecProduction.history, historyRange]);
  const crossAssets = list(data?.crossAsset);
  const crossAssetIntel = data?.crossAssetIntelligence || {};
  const relationships = list(crossAssetIntel.relationships);
  const instrumentAssets = list(data?.assets);
  const instrumentIntelligence = list(data?.instrumentIntelligence);
  const instrumentOptions = useMemo(() => {
    const symbols = [...new Set([...instrumentAssets, ...instrumentIntelligence].map(asset => asset?.symbol).filter(Boolean))];
    if (data?.wti?.symbol && !symbols.includes(data.wti.symbol)) symbols.unshift(data.wti.symbol);
    if (!symbols.includes("WTI")) symbols.unshift("WTI");
    return symbols;
  }, [instrumentAssets, instrumentIntelligence, data?.wti?.symbol]);
  const selectedIntelligence = instrumentIntelligence.find(asset => asset?.symbol === selectedInstrument);
  const selectedExistingAsset = selectedInstrument === "WTI"
    ? data?.wti || instrumentAssets.find(asset => asset.symbol === "WTI")
    : instrumentAssets.find(asset => asset.symbol === selectedInstrument);
  const selectedAsset = selectedIntelligence
    ? { ...(selectedExistingAsset || {}), ...Object.fromEntries(Object.entries(selectedIntelligence).filter(([, value]) => value !== null && value !== undefined && value !== "")) }
    : selectedExistingAsset;
  const wti = data?.wti;
  const liquidity = data?.wtiLiquidity;
  const bb = data?.bloombergConnection;
  const volatility = crossAssetIntel.volatility || {};
  const regime = crossAssetIntel.regime || {};
  const universe = crossAssetIntel.universe || {};
  const coverage = crossAssetIntel.coverage || {};
  const inventoryAvailable = inventory.status === "available";
  const eiaGlobalAvailable = global.status === "available";
  const opecAvailable = opecProduction.status === "available" && valid(opecProduction.currentMbd);
  const recommendation = "WAIT / MONITOR";
  const evidence = useMemo(() => {
    const parts = [];
    if (inventoryAvailable && valid(inventory.weeklyChange)) {
      parts.push(`EIA WCESTUS1 reports a ${inventory.weeklyChange < 0 ? "draw" : inventory.weeklyChange > 0 ? "build" : "zero change"} of ${fmt(Math.abs(inventory.weeklyChange), 0)} thousand barrels in its latest weekly observation.`);
    } else parts.push("The latest weekly U.S. crude inventory comparison is unavailable.");
    if (eiaGlobalAvailable && global.current) {
      parts.push(`EIA STEO Table 3a reports ${global.condition || "a balance state unavailable"} for ${global.current.period || "an unavailable period"}, with supply minus demand of ${fmt(global.current.balanceMbd, 3)} million barrels per day. Reported historical estimates are subject to revision; forecast months are excluded from history.`);
    } else parts.push(global.reason || "EIA STEO global supply-demand observations are unavailable.");
    if (opecAvailable) {
      parts.push(`The EIA estimate of OPEC crude-only production is ${fmt(opecProduction.currentMbd, 3)} million barrels per day for ${opecProduction.period || "an unavailable period"}. It is not an OPEC-issued report and is not added to world balance.`);
    } else if (opecProduction.reason) parts.push(`OPEC crude-only estimate unavailable: ${opecProduction.reason}`);
    return parts.join(" ");
  }, [inventoryAvailable, inventory.weeklyChange, eiaGlobalAvailable, global.current, global.condition, global.reason, opecAvailable, opecProduction.currentMbd, opecProduction.period, opecProduction.reason]);
  const correlations = [20, 60, 120];
  const wtiLevels = [
    ["Last / entry", wti?.price], ["Trend", wti?.trend], ["Direction", wti?.direction],
    ["RSI 14", wti?.rsi14], ["ATR 14", wti?.atr14], ["Support", wti?.support],
    ["Resistance", wti?.resistance], ["Stop", wti?.stop],
  ];
  const selectedMomentum = selectedAsset?.priceMomentum || {};
  const selectedTargets = list(selectedAsset?.targets);
  const selectedRrTargets = list(selectedAsset?.rrTargets);
  const events = list(data?.economicEvents?.events);
  const vix = instrumentAssets.find(asset => asset.symbol === "VIX");

  const requestAiExplanation = useCallback(async () => {
    if (aiLoading) return;
    aiControllerRef.current?.abort();
    const controller = new AbortController();
    aiControllerRef.current = controller;
    setAiLoading(true);
    setAiError("");
    try {
      const compact = {
        bloombergConnection: data?.bloombergConnection,
        publicEiaGlobalOil: (() => {
          const { history, ...summary } = data?.publicEiaGlobalOil || {};
          return summary;
        })(),
        inventories: (() => {
          const { history, historical, ...summary } = data?.inventories || {};
          return summary;
        })(),
        wti: (() => {
          const { chartHistory, ...summary } = data?.wti || {};
          return summary;
        })(),
        wtiLiquidity: data?.wtiLiquidity,
        crossAsset: data?.crossAsset,
        crossAssetIntelligence: data?.crossAssetIntelligence,
        opecProduction: data?.opecProduction,
        publicOilNews: data?.publicOilNews,
        newsSentiment: data?.newsSentiment,
        fundamentalOutlook: data?.fundamentalOutlook,
        fundamentalConfirmation: data?.fundamentalConfirmation,
        alertCandidates: data?.alertCandidates,
        assets: instrumentAssets.map(asset => ({
          symbol: asset.symbol, price: asset.price, direction: asset.direction, trend: asset.trend,
          rsi14: asset.rsi14, atr14: asset.atr14, support: asset.support, resistance: asset.resistance,
          stop: asset.stop, targets: asset.targets, rrTargets: asset.rrTargets,
          signalConfidence: asset.signalConfidence, priceMomentum: asset.priceMomentum,
        })),
      };
      const response = await apiFetch("/api/ai/analyze", {
        method: "POST", credentials: "include", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feature: "oilExplanation",
          userMessage: "Explain only supplied oil evidence in plain language, identify agreeing/conflicting factors and explicit unknowns. Cite source field names. No trade recommendation or invented facts.",
          context: JSON.stringify(compact),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error || `AI explanation request failed (${response.status})`);
      if (!result?.text) throw new Error("AI response did not include explanation text.");
      if (activeRef.current) {
        setAiText(result.text);
        setAiError("");
      }
    } catch (requestError) {
      if (requestError?.name !== "AbortError" && activeRef.current) setAiError(requestError?.message || "AI explanation could not be loaded.");
    } finally {
      if (aiControllerRef.current === controller) aiControllerRef.current = null;
      if (activeRef.current) setAiLoading(false);
    }
  }, [aiLoading, data, instrumentAssets]);
  return <section className="oil-intel" aria-labelledby="oil-intel-title">
    <div className="oil-heading">
      <div><span className="oil-kicker">SUPPLEMENTAL MARKET INTELLIGENCE / CRUDE</span>
        <h2 id="oil-intel-title">Oil supply, demand <em>&amp; momentum</em></h2>
        <p>Observed context only. Missing coverage stays unknown; no added confidence or inferred signal.</p>
      </div>
      <div className="oil-heading-actions">
        <span className={`oil-connection ${eiaGlobalAvailable ? "connected" : ""}`}><i /> EIA STEO · {eiaGlobalAvailable ? "AVAILABLE" : "DATA UNAVAILABLE"}</span>
        <button type="button" className="oil-retry" onClick={() => load(false)} disabled={loading} aria-label="Retry oil intelligence request">Retry</button>
          </div>
          </div>

    <OilObservationAlerts candidates={list(data?.alertCandidates)} alertConfig={data?.alertConfig} />

    {error && <div className="oil-error" role="status"><span>{data ? "Refresh delayed — last successful oil snapshot remains visible." : "Oil intelligence is unavailable."} {error}</span>
      <button type="button" onClick={() => load(false)} disabled={loading}>Retry</button></div>}
    {loading && !data && <div className="oil-loading" role="status" aria-label="Loading oil intelligence">
      <div /><div /><div /><span>Loading sourced oil context…</span>
    </div>}
    {!data && !loading && !error && <div className="oil-empty"><strong>No oil snapshot returned</strong><span>No values have been estimated or filled in.</span><button type="button" onClick={() => load(false)}>Retry</button></div>}

    {data && <>
      <div className="oil-panel-grid">
        <Panel number="01" title="Global Oil Market Overview" className="oil-overview">
          <div className="oil-eia-primary-banner">
            <div className="oil-eia-primary-heading">
              <span>PRIMARY GLOBAL SERIES · EIA STEO TABLE 3a</span>
              <b className={eiaGlobalAvailable ? "available" : "unavailable"}>{eiaGlobalAvailable ? "SOURCE OBSERVATIONS AVAILABLE" : "DATA UNAVAILABLE"}</b>
            </div>
            <p>{global.observationKind || "EIA reported historical estimates (subject to revision). Forecast observations are excluded from the historical series."}</p>
            {global.stale && <small className="oil-eia-caveat">Latest source observation is stale; retained values describe the reported historical period only.</small>}
          </div>
          <div className="oil-eia-source-grid">
            <div><span>Source</span><b>{global.source || "EIA STEO Table 3a"}</b>
              {global.sourceUrl && <a href={global.sourceUrl} target="_blank" rel="noreferrer">Open official source</a>}</div>
            <div><span>Publication date</span><b>{global.publicationDate || NA}</b></div>
            <div><span>Last historical period</span><b>{global.lastHistoricalPeriod || global.current?.period || NA}</b></div>
            <div><span>Forecast months excluded</span><b>{Array.isArray(global.excludedForecastMonths) ? global.excludedForecastMonths.join(", ") || "None reported" : unknown(global.excludedForecastMonths)}</b></div>
          </div>
          <div className="oil-crosscheck">
            <div className="oil-crosscheck-title"><span>EIA STEO · REPORTED HISTORICAL ESTIMATES</span><b>Primary source</b></div>
            {eiaGlobalAvailable && global.current ? <>
              <div className="oil-fact-row">
                <Fact label="Latest historical period" value={global.lastHistoricalPeriod || global.current.period || NA} />
                <Fact label="Supply − demand · mb/d" value={`${fmt(global.current.balanceMbd, 3)} mb/d`} detail={global.condition || NA} />
                <Fact label="Reported supply · mb/d" value={`${fmt(global.current.supplyMbd, 3)} mb/d`} />
                <Fact label="Reported demand · mb/d" value={`${fmt(global.current.demandMbd, 3)} mb/d`} />
              </div>
            <Meta observation={global.current.period} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source || "EIA STEO Table 3a"} />
            </> : <><Unknown>{global.reason || "EIA STEO global oil observations are unavailable from the source."}</Unknown>
              <Meta observation={NA} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source || "EIA STEO Table 3a · unavailable"} /></>}
          </div>
          <details className="oil-bloomberg-details">
            <summary>Optional Bloomberg feed metadata · not required for the EIA observations above</summary>
            <div className="oil-status-banner"><strong>{bb?.status === "connected" ? "Bloomberg connected" : "Bloomberg metadata unavailable"}</strong>
              <span>{bb?.reason || "Optional licensed feed status only; EIA STEO is the primary global series."}</span></div>
            <div className="oil-ticker-list">{list(bb?.series).map(item => <div key={item.ticker}>
              <span>{item.expected} · label unverified</span><b>{item.status || NA}</b><small>{item.ticker} · expected {item.frequency || NA}, unverified</small>
            </div>)}</div>
            <Meta observation={NA} retrieved={NA} frequency={NA} source="Optional Bloomberg metadata" />
          </details>
        </Panel>

        <Panel number="02" title="Supply & Demand Momentum">
          {eiaGlobalAvailable && global.momentum ? <div className="oil-momentum">
            <div className="oil-momentum-primary"><span>EIA STEO · PRIMARY GLOBAL SERIES</span><strong>{global.momentum.classification || NA}</strong>
              <small>Balance change {fmt(global.momentum.currentMbd, 3)} mb/d · score {valid(global.momentum.score) ? fmt(global.momentum.score, 0) : NA}</small></div>
            <div className="oil-fact-row four">
              <Fact label="3-month trend" value={valid(global.momentum.threeMonthAverageMbd ?? global.momentum.threeMonthTrendMbd) ? `${fmt(global.momentum.threeMonthAverageMbd ?? global.momentum.threeMonthTrendMbd, 3)} mb/d` : NA} />
              <Fact label="6-month trend" value={valid(global.momentum.sixMonthAverageMbd ?? global.momentum.sixMonthTrendMbd) ? `${fmt(global.momentum.sixMonthAverageMbd ?? global.momentum.sixMonthTrendMbd, 3)} mb/d` : NA} />
              <Fact label="12-month trend" value={valid(global.momentum.twelveMonthAverageMbd ?? global.momentum.twelveMonthTrendMbd) ? `${fmt(global.momentum.twelveMonthAverageMbd ?? global.momentum.twelveMonthTrendMbd, 3)} mb/d` : NA} />
              <Fact label="Acceleration" value={valid(global.momentum.accelerationMbd) ? `${fmt(global.momentum.accelerationMbd, 3)} mb/d` : NA} />
            </div>
            <div className="oil-acceleration-state"><span>ACCELERATION STATE</span><b>{unknown(global.momentum.accelerationState)}</b>
              <small>Current score {valid(global.momentum.score) ? fmt(global.momentum.score, 0) : NA} · reversal {unknown(global.momentum.reversal ?? global.momentum.reversalConfirmed)}</small></div>
            <OilMomentumChart rows={globalHistory} periodLabel={period} />
            <p className="oil-method">{global.momentum.method || "Methodology unavailable."}</p>
            <div className="oil-unknown compact">Licensed news sentiment is not supplied here. The EIA OPEC crude-only estimate is shown separately and is not added to global balance.</div>
            <Meta observation={global.current?.period} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source} />
          </div> : <><Unknown>{global.reason || "Global supply and demand momentum is unavailable. No neutral or directional state is assumed."}</Unknown>
            <Meta observation={NA} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source || "EIA STEO Table 3a · unavailable"} /></>}
          <p className="oil-footnote">Historical lead/lag: {data.historicalAnalysis?.status === "available"
            ? "Verified publication-time comparisons available."
            : data.historicalAnalysis?.reason || "Data Unavailable — immutable publication-time history has not been supplied."}</p>
        </Panel>

        <Panel number="03" title="Supply vs Demand Chart" className="oil-chart-panel">
          {eiaGlobalAvailable ? <>
            <OilMomentumChart rows={globalHistory} periodLabel={period} showSupplyDemand />
            <p className="oil-footnote">EIA STEO reported historical estimates only; forecast months are excluded and historical estimates are subject to revision. This series is separate from weekly U.S. inventory and the EIA OPEC crude-only estimate.</p>
            <Meta observation={global.lastHistoricalPeriod || global.current?.period} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source || "EIA STEO Table 3a"} />
          </> : <><Unknown>{global.reason || "EIA STEO global supply-demand history is unavailable."}</Unknown>
            <Meta observation={NA} retrieved={time(global.retrievedAt)} frequency={global.frequency} source={global.source || "EIA STEO Table 3a · unavailable"} /></>}
        </Panel>

        <Panel number="04" title="US Crude Inventories" className="oil-inventory">
          <div className="oil-inventory-top">
            <div><span className="oil-source-label">EIA WCESTUS1 · WEEKLY U.S. CRUDE</span><strong>{inventory.label || "U.S. commercial crude oil ending stocks, excluding SPR"}</strong></div>
            <div className="oil-period" role="group" aria-label="Inventory history period">
              {PERIODS.map(item => <button type="button" key={item.id} className={period === item.id ? "active" : ""}
                aria-pressed={period === item.id} onClick={() => setPeriod(item.id)}>{item.label}</button>)}
            </div>
          </div>
          {inventoryAvailable ? <>
               <div className="oil-fact-row four">
              <Fact label="Latest stocks" value={`${fmt(inventory.current, 0)} thousand barrels`} detail={inventory.lastObservationDate || NA} />
              <Fact label="Weekly change" value={`${valid(inventory.weeklyChange) && Number(inventory.weeklyChange) > 0 ? "+" : ""}${fmt(inventory.weeklyChange, 0)} thousand barrels`} detail={inventory.weeklyChangeDirection || NA} />
              <Fact label="4-week change" value={`${fmt(inventory.fourWeekChange, 0)} thousand barrels`} />
              <Fact label="13-week change" value={`${fmt(inventory.thirteenWeekChange, 0)} thousand barrels`} />
            </div>
            <div className="oil-inventory-momentum">Inventory momentum · <b>{inventory.inventoryMomentum || NA}</b>{inventory.stale && <span> · showing last successful upstream observations</span>}</div>
            <HistoryChart rows={inventoryHistory} lines={[{ key: "thousandBarrels", label: "Crude stocks", color: "#d4af37" }]}
              unit="thousand barrels" label="EIA weekly crude inventory history" />
            <div className="oil-history-note">Limited history: {inventoryHistory.length} observations in selected period; available source history only, no interpolation.</div>
            <div className="oil-table-scroll"><table className="oil-history-table">
              <caption>Recent EIA inventory observations · exact unit: thousand barrels</caption>
              <thead><tr><th scope="col">Observation date</th><th scope="col">Stocks (thousand barrels)</th><th scope="col">Week change (thousand barrels)</th></tr></thead>
              <tbody>{list(inventory.historical).filter(point => point?.date && valid(point.thousandBarrels)).slice(-12).reverse().map((point, index, rows) => {
                const prior = rows[index + 1];
                const change = prior ? Number(point.thousandBarrels) - Number(prior.thousandBarrels) : null;
                return <tr key={point.date}><td>{point.date}</td><td>{fmt(point.thousandBarrels, 0)}</td><td>{valid(change) ? `${change > 0 ? "+" : ""}${fmt(change, 0)}` : NA}</td></tr>;
              })}</tbody>
            </table></div>
            <Meta observation={inventory.lastObservationDate} retrieved={time(inventory.retrievedAt)} frequency={inventory.frequency} source={inventory.source} />
            {inventory.methodology && <p className="oil-footnote">{inventory.methodology}</p>}
          </> : <><Unknown>{inventory.reason || "EIA weekly inventory history unavailable."}</Unknown>
            <Meta observation={NA} retrieved={time(inventory.retrievedAt)} frequency={inventory.frequency} source={inventory.source} /></>}
        </Panel>

        <Panel number="05" title="OPEC Production">
          <div className="oil-opec-label">EIA ESTIMATE · OPEC CRUDE ONLY</div>
          <div className={`oil-opec-status ${opecAvailable ? "available" : "unavailable"}`} role="status">
            {opecAvailable ? "EIA OBSERVATION AVAILABLE" : "DATA UNAVAILABLE"}
          </div>
          <div className="oil-opec-caveat">This is an EIA estimate of OPEC crude production, not an OPEC-issued report. It is displayed separately and is never added to world supply-demand balance.</div>
          {opecAvailable ? <>
            <div className="oil-fact-row three">
              <Fact label="Latest period" value={opecProduction.period || NA} />
              <Fact label="Current production · mb/d" value={`${fmt(opecProduction.currentMbd, 3)} mb/d`} />
              <Fact label="Previous production · mb/d" value={`${fmt(opecProduction.previousMbd, 3)} mb/d`} />
              <Fact label="Change · mb/d" value={`${valid(opecProduction.changeMbd) && Number(opecProduction.changeMbd) > 0 ? "+" : ""}${fmt(opecProduction.changeMbd, 3)} mb/d`} />
              <Fact label="3-month change · mb/d" value={`${valid(opecProduction.threeMonthChangeMbd) && Number(opecProduction.threeMonthChangeMbd) > 0 ? "+" : ""}${fmt(opecProduction.threeMonthChangeMbd, 3)} mb/d`} />
              <Fact label="6-month change · mb/d" value={`${valid(opecProduction.sixMonthChangeMbd) && Number(opecProduction.sixMonthChangeMbd) > 0 ? "+" : ""}${fmt(opecProduction.sixMonthChangeMbd, 3)} mb/d`} />
              <Fact label="12-month change · mb/d" value={`${valid(opecProduction.twelveMonthChangeMbd) && Number(opecProduction.twelveMonthChangeMbd) > 0 ? "+" : ""}${fmt(opecProduction.twelveMonthChangeMbd, 3)} mb/d`} />
              <Fact label="Classification" value={unknown(opecProduction.classification)} />
            </div>
            <HistoryChart rows={opecHistory} lines={[{ key: "productionMbd", label: "OPEC crude production estimate", color: "#d4af37" }]}
              unit="mb/d" label={`EIA OPEC crude-only production history · ${period}`} />
            <div className="oil-history-note">Period filter: {period.toUpperCase()} · {opecHistory.length} sourced monthly observations. No forecast months or interpolated values are shown.</div>
            <p className="oil-method">{opecProduction.methodology || "Methodology unavailable."}</p>
            <Meta observation={opecProduction.period} retrieved={time(opecProduction.retrievedAt)} frequency="Monthly"
              source={opecProduction.source || "EIA OPEC crude-only estimate"} />
            {opecProduction.sourceUrl && <a className="oil-source-link" href={opecProduction.sourceUrl} target="_blank" rel="noreferrer">Open EIA source</a>}
            <div className="oil-publication-meta">Publication date · {opecProduction.publicationDate || NA}{opecProduction.stale ? " · stale source observation" : ""}</div>
          </> : <>
            <Unknown>{opecProduction.reason || "EIA OPEC crude-only production estimate is unavailable from the source."}</Unknown>
            <Meta observation={NA} retrieved={time(opecProduction.retrievedAt)} frequency="Monthly"
              source={opecProduction.source || "EIA OPEC crude-only estimate · unavailable"} />
          </>}
        </Panel>

        <Panel number="06" title="Fundamental Outlook">
          <div className="oil-outlook">
            <span>COMBINED FUNDAMENTAL RECOMMENDATION · NOT CALIBRATED</span><strong>{recommendation}</strong>
            <p>{eiaGlobalAvailable && opecAvailable
              ? "EIA STEO global reported estimates and a separate EIA estimate of OPEC crude-only production are available. They provide source context, but the unified recommendation is not historically calibrated and remains WAIT / MONITOR."
              : `Unified scoring is not calibrated and remains WAIT / MONITOR. ${!eiaGlobalAvailable ? `EIA STEO global observations unavailable: ${global.reason || "source data unavailable"}. ` : ""}${!opecAvailable ? `EIA OPEC crude-only estimate unavailable: ${opecProduction.reason || "source data unavailable"}.` : ""}`}</p>
          </div>
          <div className="oil-fundamental-list">
            <div><span>Global oil supply / demand · EIA STEO</span><b>{eiaGlobalAvailable ? `Available · ${global.lastHistoricalPeriod || global.current?.period || NA}` : "Data Unavailable"}</b></div>
            <div><span>OPEC crude-only estimate · EIA</span><b>{opecAvailable ? `Available · ${opecProduction.period || NA}` : "Data Unavailable"}</b></div>
            <div><span>Licensed news & sentiment</span><b>{data.newsSentiment?.label || "Data Unavailable"}</b></div>
            <div><span>Unified calibration</span><b>Not calibrated · WAIT / MONITOR</b></div>
          </div>
          {data.newsSentiment?.reason && <p className="oil-footnote">{data.newsSentiment.reason}</p>}
          <details className="oil-event-details">
            <summary>Official EIA oil publications · {list(data.publicOilNews?.articles).length}</summary>
            <p className="oil-footnote">{data.publicOilNews?.limitation || data.publicOilNews?.reason || "Public oil-news metadata is unavailable."}
              {data.publicOilNews?.stale ? " Refresh delayed — these are previously retrieved publications." : ""}</p>
            {data.publicOilNews?.status === "available" && list(data.publicOilNews.articles).length > 0
              ? <div className="oil-table-scroll"><table><thead><tr><th>Publication date</th><th>Official article</th></tr></thead>
                <tbody>{list(data.publicOilNews.articles).map(article => <tr key={article.id}>
                  <td>{article.publishedAt?.slice(0, 10) || NA}</td>
                  <td><a href={article.url} target="_blank" rel="noreferrer">{article.title}</a>
                    <p className="oil-footnote">{article.summary}</p><small>{article.source}</small></td>
                </tr>)}</tbody></table></div>
              : <p className="oil-footnote">No verified oil-specific articles are currently supplied by this feed. No sentiment score is inferred.</p>}
          </details>
          <div className="oil-api-fundamentals">
            <div className="oil-section-label">BACKEND FUNDAMENTAL OUTLOOK · SEPARATE FROM ORIGINAL TECHNICALS</div>
            {data.fundamentalOutlook ? <>
              <div className="oil-fact-row four">
                <Fact label="Status" value={unknown(data.fundamentalOutlook.status)} />
                <Fact label="Signal" value={unknown(data.fundamentalOutlook.signal)} />
                <Fact label="Condition" value={unknown(data.fundamentalOutlook.condition)} />
                <Fact label="Direction of change" value={unknown(data.fundamentalOutlook.directionOfChange)} />
              </div>
              <div className="oil-regime-detail">
                <div><b>Factors</b>{renderEntries(data.fundamentalOutlook.factors)}</div>
                <div><b>Rules</b>{renderEntries(data.fundamentalOutlook.rules)}</div>
              </div>
            </> : <Unknown>Backend fundamental outlook was not supplied.</Unknown>}
            <div className="oil-section-label oil-confirmation-label">FUNDAMENTAL CONFIRMATION · DISTINCT API FIELD</div>
            <p className="oil-footnote">This backend confirmation is displayed as supplied and is separate from the combined WAIT / MONITOR state.</p>
            {data.fundamentalConfirmation ? <div className="oil-confirmation">
              <Fact label="Label" value={unknown(data.fundamentalConfirmation.label)} />
              <Fact label="Recommendation" value={unknown(data.fundamentalConfirmation.recommendation)} />
              <Fact label="Reason" value={unknown(data.fundamentalConfirmation.reason)} />
            </div> : <Unknown>Fundamental confirmation was not supplied.</Unknown>}
            <Meta observation={NA} retrieved={NA} frequency={NA} source="Backend fundamental fields · source metadata unavailable" />
          </div>
          <Meta observation={eiaGlobalAvailable ? global.current?.period : NA} retrieved={eiaGlobalAvailable ? time(global.retrievedAt) : NA}
            frequency={eiaGlobalAvailable ? global.frequency : NA}
            source={`${eiaGlobalAvailable ? global.source || "EIA STEO Table 3a" : "EIA STEO unavailable"} · ${opecAvailable ? opecProduction.source || "EIA OPEC crude-only estimate" : "OPEC crude-only estimate unavailable"}`} />
        </Panel>

        <Panel number="07" title="WTI Trading Confirmation">
          <p className="oil-panel-copy">Existing Alpha Desk WTI technical snapshot, shown as received. This panel does not modify the technical engine, levels, or emitted signals.</p>
          {wti ? <>
            <div className="oil-fact-row four">{wtiLevels.map(([label, value]) => <Fact key={label} label={label} value={valid(value) ? fmt(value) : value ?? NA} />)}</div>
            <div className="oil-fact-row three oil-wti-targets">
              {[0, 1, 2].map(index => <Fact key={`target-${index}`} label={`Original TP${index + 1}`} value={fmt(list(wti.targets)[index])} />)}
              {[0, 1, 2].map(index => <Fact key={`rr-${index}`} label={`Original R:R TP${index + 1}`} value={valid(list(wti.rrTargets)[index]) ? `${fmt(list(wti.rrTargets)[index])}R` : NA} />)}
              <Fact label="Original signal confidence" value={valid(wti.signalConfidence) ? `${fmt(wti.signalConfidence, 1)}%` : NA} />
            </div>
            <Meta observation={time(wti.updatedAt)} retrieved={NA} frequency={wti.frequency} source={wti.priceSource} />
            <div className="oil-liquidity">
              <span>WTI LIQUIDITY · SEPARATE DISPLAY-ONLY CONTEXT</span>
              <div><b>{liquidity?.state || NA}</b><span>{liquidity?.holidayName || liquidity?.reason || "No holiday note reported."}</span></div>
              <small>{liquidity?.source || NA}{liquidity?.date ? ` · ${liquidity.date}` : ""}</small>
              <div className="oil-advisory"><span>HOLIDAY ADVISORY · DISPLAY ONLY</span><b>{liquidity?.advisory?.recommendation || NA}</b>
                <small>Entry {fmt(liquidity?.advisory?.entry)} · stop {fmt(liquidity?.advisory?.stop)} · TP1 {fmt(liquidity?.advisory?.tp1)} · R:R {valid(liquidity?.advisory?.riskReward) ? `${fmt(liquidity.advisory.riskReward)}R` : NA} · confidence {valid(liquidity?.advisory?.confidence) ? `${fmt(liquidity.advisory.confidence, 1)}%` : NA}</small>
                <small>Display-only values; original technical targets and levels above are unchanged.</small>
              </div>
            </div>
          </> : <><Unknown>WTI was not present in the existing Alpha Desk snapshot.</Unknown>
            <Meta observation={NA} retrieved={NA} frequency={NA} source={NA} /></>}
        </Panel>

        <Panel number="08" title="Cross-Asset Impact" className="oil-crossasset">
          <p className="oil-panel-copy">API-measured relationships and returns only. Correlation, divergence, and possible explanations do not establish causation or permanent drivers.</p>
          {relationships.length ? <div className="oil-table-scroll"><table className="oil-correlation-table oil-relationship-table">
            <thead><tr><th scope="col">Relationship</th>{correlations.map(window => <th scope="col" key={window}>{window}D</th>)}
              <th scope="col">State</th><th scope="col">Current corr.</th><th scope="col">Change</th><th scope="col">Divergence</th></tr></thead>
            <tbody>{relationships.map((row, index) => <tr key={`${row.left}-${row.right}-${index}`}>
              <th scope="row">{row.left} / {row.right}<small>{row.observedDate || NA} · {valid(row.alignedIntervals) ? `${row.alignedIntervals} aligned intervals` : NA}</small></th>
              {correlations.map(window => <td key={window}>{valid(row.windows?.[window]) ? Number(row.windows[window]).toFixed(2) : NA}</td>)}
              <td>{unknown(row.state)}</td>
              <td>{valid(row.currentCorrelation) ? Number(row.currentCorrelation).toFixed(3) : NA}</td>
              <td>{valid(row.correlationChange) ? Number(row.correlationChange).toFixed(3) : NA}</td>
              <td>{unknown(row.divergence)}</td>
            </tr>)}</tbody>
          </table></div> : crossAssets.length ? <div className="oil-table-scroll"><table className="oil-correlation-table">
            <thead><tr><th scope="col">Asset</th>{correlations.map(window => <th scope="col" key={window}>{window}D</th>)}<th scope="col">API state</th><th scope="col">Window shift</th></tr></thead>
            <tbody>{crossAssets.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th>
              {correlations.map(window => <td key={window}>{valid(row.correlations?.[window]) ? Number(row.correlations[window]).toFixed(2) : NA}</td>)}
              <td>{row.state || NA}</td><td>{row.changing === true ? "Yes" : row.changing === false ? "No" : NA}</td>
            </tr>)}</tbody>
          </table></div> : <Unknown>WTI cross-asset relationship observations are unavailable.</Unknown>}
          {relationships.length > 0 && <div className="oil-divergence-details">
            <span>MEASURED RELATIONSHIP DIAGNOSTICS</span>
            {relationships.slice(0, 8).map((row, index) => <details key={`diagnostic-${row.left}-${row.right}-${index}`}>
              <summary>{row.left} / {row.right} · divergence {unknown(row.divergence)} · standardized magnitude {fmt(row.standardizedMagnitude)} · strength {fmt(row.strengthScore)}</summary>
              <div className="oil-diagnostic-facts">
                <Fact label={`${row.left || "Left"} actual return`} value={valid(row.actualRelationship?.leftReturnPct) ? `${fmt(row.actualRelationship.leftReturnPct)}%` : NA} />
                <Fact label={`${row.right || "Right"} actual return`} value={valid(row.actualRelationship?.rightReturnPct) ? `${fmt(row.actualRelationship.rightReturnPct)}%` : NA} />
                <Fact label="Expected right return" value={valid(row.expectedRightReturnPct) ? `${fmt(row.expectedRightReturnPct)}%` : NA} />
                <Fact label="Historical correlation" value={valid(row.historicalCorrelation) ? Number(row.historicalCorrelation).toFixed(3) : NA} />
                <Fact label="Persistence sessions" value={valid(row.persistenceSessions) ? String(row.persistenceSessions) : NA} />
              </div>
              {row.methodology && <p>{row.methodology}</p>}
              {list(row.possibleExplanations).length > 0 && <p><b>Possible explanations provided by source:</b> {list(row.possibleExplanations).join(" · ")}</p>}
            </details>)}
          </div>}
          <Meta observation={relationships.map(row => row.observedDate).filter(Boolean).sort().at(-1)} retrieved={NA}
            frequency="20 / 60 / 120 return windows" source="data.crossAssetIntelligence.relationships" />
        </Panel>

        <Panel number="09" title="Instrument Intelligence Summary" className="oil-instrument-panel">
          <div className="oil-instrument-toolbar">
            <label htmlFor="oil-instrument-select">SELECT OBSERVED INSTRUMENT</label>
            <select id="oil-instrument-select" value={selectedInstrument} onChange={event => setSelectedInstrument(event.target.value)}>
              {instrumentOptions.map(symbol => <option key={symbol} value={symbol}>{symbol}</option>)}
            </select>
          </div>
          <div className="oil-instrument-coverage">
            <div><span>OBSERVED UNIVERSE</span><b>{hasValue(universe) ? compactObject(universe) : "Universe metadata unavailable."}</b></div>
            <div><span>COVERAGE</span><b>{hasValue(coverage) ? compactObject(coverage) : "Coverage metadata unavailable; not all app instruments are implied to be covered."}</b></div>
          </div>
          {selectedAsset ? <>
            <div className="oil-selected-name"><strong>{selectedInstrument}</strong><span>{selectedIntelligence?.coverage || "Existing technical snapshot · no inference from trend into emitted direction"}</span></div>
            {selectedIntelligence && (!valid(selectedIntelligence.price) || selectedIntelligence.status === "DATA UNAVAILABLE") &&
              <div className="oil-unsupported-note" role="note">Research coverage unavailable for this symbol. It is not a tradability or scoring authorization.</div>}
            <div className="oil-fact-row four">
              <Fact label="Last price" value={fmt(selectedAsset.price)} />
              <Fact label="Emitted direction" value={unknown(selectedAsset.direction)} />
              <Fact label="Trend (separate)" value={unknown(selectedAsset.trend)} />
              <Fact label="Setup status" value={unknown(selectedAsset.status)} />
              <Fact label="RSI 14" value={fmt(selectedAsset.rsi14)} />
              <Fact label="ATR 14" value={fmt(selectedAsset.atr14)} />
              <Fact label="Support" value={fmt(selectedAsset.support)} />
              <Fact label="Resistance" value={fmt(selectedAsset.resistance)} />
              <Fact label="Stop" value={fmt(selectedAsset.stop)} />
              <Fact label="TP1" value={fmt(selectedTargets[0])} />
              <Fact label="TP2" value={fmt(selectedTargets[1])} />
              <Fact label="TP3" value={fmt(selectedTargets[2])} />
              <Fact label="R:R TP1" value={valid(selectedRrTargets[0]) ? `${fmt(selectedRrTargets[0])}R` : NA} />
              <Fact label="R:R TP2" value={valid(selectedRrTargets[1]) ? `${fmt(selectedRrTargets[1])}R` : NA} />
              <Fact label="R:R TP3" value={valid(selectedRrTargets[2]) ? `${fmt(selectedRrTargets[2])}R` : NA} />
              <Fact label="Signal confidence" value={valid(selectedAsset.signalConfidence) ? `${fmt(selectedAsset.signalConfidence, 1)}%` : NA} />
            </div>
            <div className="oil-momentum-summary">
              <span>PRICE MOMENTUM · {unknown(selectedMomentum.kind)}</span>
              <div className="oil-fact-row four">
                <Fact label="5 sessions" value={valid(selectedMomentum.short5SessionsPct) ? `${fmt(selectedMomentum.short5SessionsPct)}%` : NA} />
                <Fact label="20 sessions" value={valid(selectedMomentum.medium20SessionsPct) ? `${fmt(selectedMomentum.medium20SessionsPct)}%` : NA} />
                <Fact label="60 sessions" value={valid(selectedMomentum.long60SessionsPct) ? `${fmt(selectedMomentum.long60SessionsPct)}%` : NA} />
                <Fact label="5-session acceleration" value={valid(selectedMomentum.acceleration5SessionsPct) ? `${fmt(selectedMomentum.acceleration5SessionsPct)}%` : NA} />
                  <Fact label="Normalized 20-session score · research only" value={valid(selectedMomentum.normalized20SessionScore) ? fmt(selectedMomentum.normalized20SessionScore, 1) : NA}
                    detail={valid(selectedMomentum.normalized20SessionScore) ? "Signed empirical 20-session price-momentum percentile; overlapping windows are descriptive, not a win rate." : "Methodology unavailable"} />
              </div>
              <Meta observation={selectedMomentum.observedAt ? time(selectedMomentum.observedAt) : NA} retrieved={NA}
                frequency={unknown(selectedMomentum.kind)} source="Alpha asset priceMomentum" />
              <p className="oil-footnote">Reversal confirmed: {selectedMomentum.reversalConfirmed === true ? "Yes" : selectedMomentum.reversalConfirmed === false ? "No" : NA}. Missing momentum fields are not derived from trend.</p>
            </div>
              <InstrumentResearchDetails instrument={selectedAsset} events={list(selectedIntelligence?.economicEventRisk?.events)} />
              {selectedInstrument === "USDCAD" && selectedIntelligence?.oilCadContext && <div className="oil-cad-relationships">
                <span>USDCAD ORIGINAL MEASURED RELATIONSHIPS</span>
                {list(selectedIntelligence.crossAssetRelationships).length ? <div className="oil-table-scroll"><table className="oil-correlation-table">
                  <thead><tr><th scope="col">Pair</th><th scope="col">20D</th><th scope="col">60D</th><th scope="col">120D</th><th scope="col">State / divergence</th></tr></thead>
                  <tbody>{list(selectedIntelligence.crossAssetRelationships).map((relationship, index) => <tr key={`${relationship.left}-${relationship.right}-${index}`}>
                    <th scope="row">{relationship.left} / {relationship.right}</th>
                    {[20, 60, 120].map(window => <td key={window}>{valid(relationship.windows?.[window]) ? Number(relationship.windows[window]).toFixed(3) : NA}</td>)}
                    <td>{[relationship.state, relationship.divergence].filter(Boolean).join(" · ") || NA}</td>
                  </tr>)}</tbody>
                </table></div> : <Unknown>No measured USDCAD relationship rows supplied.</Unknown>}
                <p className="oil-footnote">These remain the original measured USDCAD correlations and its own signal. No inverse CAD link is inferred from WTI.</p>
              </div>}
          </> : <Unknown>No existing Alpha Desk asset snapshot is available for this selection.</Unknown>}
          <div className="oil-instrument-unknowns">
            <span>FUNDAMENTALS · {NA}</span><span>LICENSED NEWS / SENTIMENT · {data.newsSentiment?.label || NA}</span>
          </div>
          <div className="oil-regime-summary">
            <div className="oil-section-label">CROSS-ASSET REGIME · UNKNOWN FIELDS STAY UNKNOWN</div>
            <div className="oil-regime-pairs">
              <Fact label="Regime confidence" value={valid(regime.confidence) ? fmt(regime.confidence) : NA} />
              <Fact label="Regime momentum" value={unknown(regime.momentum)} />
              <Fact label="VIX reading" value={fmt(volatility.value)} detail={volatility.state || NA} />
              <Fact label="VIX percentile" value={valid(volatility.percentile) ? `${fmt(volatility.percentile, 1)} / 100` : NA} />
              <Fact label="VIX MA 20" value={fmt(volatility.ma20)} />
              <Fact label="VIX MA 50" value={fmt(volatility.ma50)} />
              <Fact label="VIX change" value={fmt(volatility.change)} />
              <Fact label="VIX momentum (5 / 20 / 60 sessions)" value={volatility.momentum
                ? [volatility.momentum.short5SessionsPct,volatility.momentum.medium20SessionsPct,volatility.momentum.long60SessionsPct].map(value=>valid(value)?`${fmt(value)}%`:NA).join(" / ")
                : NA} />
            </div>
            <Meta observation={time(volatility.observedAt)} retrieved={NA} frequency={unknown(volatility.frequency)}
              source={volatility.source || "crossAssetIntelligence.volatility"} />
            {vix?.priceMomentum && <p className="oil-footnote">VIX asset momentum: 5S {valid(vix.priceMomentum.short5SessionsPct) ? `${fmt(vix.priceMomentum.short5SessionsPct)}%` : NA} · 20S {valid(vix.priceMomentum.medium20SessionsPct) ? `${fmt(vix.priceMomentum.medium20SessionsPct)}%` : NA} · 60S {valid(vix.priceMomentum.long60SessionsPct) ? `${fmt(vix.priceMomentum.long60SessionsPct)}%` : NA}.</p>}
            <div className="oil-regime-detail">
              <div><b>Dimensions</b>{renderEntries(regime.dimensions)}</div>
              <div><b>Evidence</b>{renderEntries(regime.evidence)}</div>
              <div><b>Limitations</b>{renderEntries(regime.limitations)}</div>
            </div>
            {volatility.methodology && <p className="oil-footnote">VIX methodology: {volatility.methodology}</p>}
          </div>
          <div className="oil-events">
            <div><span>ECONOMIC EVENTS</span><b>{data.economicEvents?.status || NA}</b></div>
            <p>{data.economicEvents?.limitation || "Event feed limitation unavailable."} · Source: {data.economicEvents?.source || NA}</p>
            {events.length ? <details className="oil-event-details" open={eventsOpen} onToggle={event => setEventsOpen(event.currentTarget.open)}>
              <summary>Source event observations · {events.length}</summary>
              <div className="oil-table-scroll"><table className="oil-event-table">
                <thead><tr><th scope="col">Title / name</th><th scope="col">Country</th><th scope="col">Date / time</th><th scope="col">Impact</th><th scope="col">Forecast / expected</th><th scope="col">Actual</th><th scope="col">Previous</th><th scope="col">Revised</th><th scope="col">Surprise raw</th><th scope="col">Unit</th></tr></thead>
                <tbody>{events.map((event, index) => <tr key={event.id || `${event.date}-${index}`}>
                  <td>{unknown(event.title || event.name || event.event)}</td>
                  <td>{unknown(event.country || event.countryName)}</td>
                  <td>{unknown(event.dateTime || [event.date, event.time].filter(Boolean).join(" ") || event.observedAt)}</td>
                  <td>{unknown(event.impact)}</td>
                  <td>{unknown(event.forecast ?? event.expected)}</td>
                  <td>{unknown(event.actual)}</td>
                   <td>{unknown(event.previous)}</td>
                   <td>{unknown(event.revised ?? event.revisedPrevious)}</td>
                  <td>{unknown(event.surprise?.raw)}</td>
                  <td>{unknown(event.surprise?.unit)}</td>
                </tr>)}</tbody>
              </table></div>
              <p>Surprises are actual minus consensus in compatible source units; explicit K/M/B scales are normalized and percentage differences use percentage points. Missing releases or unverified units remain unavailable. A surprise sign is not a bullish/bearish market-impact prediction.</p>
            </details> : <small>No event observations supplied.</small>}
            <Meta observation={events.map(event => event.observedAt || event.date).filter(Boolean).sort().at(-1)}
              retrieved={NA} frequency={data.economicEvents?.frequency} source={data.economicEvents?.source} />
          </div>
        </Panel>
      </div>

      <div className="oil-evidence"><div><span>DETERMINISTIC EVIDENCE SUMMARY</span><p>{evidence}</p></div>
        <small>Generated from the displayed source fields only. Not AI-generated and not a trade signal.</small></div>
      <div className="oil-ai-explainer">
        <div className="oil-ai-heading"><div><span>OPTIONAL USER-REQUESTED ANALYSIS</span><strong>Oil evidence explanation</strong>
          <small>AI-generated when requested. It may be incomplete or mistaken; verify cited fields and source records.</small></div>
          <button type="button" onClick={requestAiExplanation} disabled={aiLoading}>{aiLoading ? "Generating…" : aiText ? "Retry explanation" : "Explain supplied evidence"}</button>
        </div>
        {aiError && <div className="oil-ai-error" role="alert">{aiError}<button type="button" onClick={requestAiExplanation} disabled={aiLoading}>Retry</button></div>}
        {aiText && <div className="oil-ai-result"><span>AI-GENERATED · NOT A TRADE RECOMMENDATION</span><p>{aiText}</p></div>}
      </div>
      <div className="oil-events-foot">
        Economic events are reported from data.economicEvents only; event feed status and limitations apply.
      </div>
      <div className="oil-provenance">{list(data.disclaimers).map((item, index) => <p key={`${index}-${item}`}>{item}</p>)}
        <Meta observation={NA} retrieved={time(retrievedAt)} frequency="Oil endpoint · poll no more than every 15 minutes" source="Alpha Desk oil-intelligence API" />
      </div>
    </>}
  </section>;
}

