import React, { useMemo, useState } from "react";
import { filterOilAlerts } from "./oilAlertFilters";

const NA = "Data Unavailable";
const ALERT_PREFS_KEY = "clvrquant:oil-intelligence:alert-preferences:v1";
const ALERT_SEEN_KEY = "clvrquant:oil-intelligence:seen-alert-ids:v1";
const DEFAULT_ALERT_CONFIG = {
  minimumInventoryChangeThousandBarrels: 1000,
  minimumBalanceChangeMbd: 0.2,
  minimumOpecChangeMbd: 0.1,
};
const valid = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const fmt = (value, digits = 2) => valid(value)
  ? Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  : NA;
const unknown = value => value === null || value === undefined || value === "" ? NA
  : typeof value === "object" ? JSON.stringify(value) : value;
const time = value => {
  if (value === null || value === undefined || value === "") return NA;
  const date = valid(value) ? new Date(Number(value)) : new Date(value);
  return Number.isNaN(date.getTime()) ? NA : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function readStoredPrefs() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || "null");
    return {
      enabled: stored?.enabled !== false,
      minimumInventoryChangeThousandBarrels: Math.max(DEFAULT_ALERT_CONFIG.minimumInventoryChangeThousandBarrels, Number(stored?.minimumInventoryChangeThousandBarrels) || DEFAULT_ALERT_CONFIG.minimumInventoryChangeThousandBarrels),
      minimumBalanceChangeMbd: Math.max(DEFAULT_ALERT_CONFIG.minimumBalanceChangeMbd, Number(stored?.minimumBalanceChangeMbd) || DEFAULT_ALERT_CONFIG.minimumBalanceChangeMbd),
      minimumOpecChangeMbd: Math.max(DEFAULT_ALERT_CONFIG.minimumOpecChangeMbd, Number(stored?.minimumOpecChangeMbd) || DEFAULT_ALERT_CONFIG.minimumOpecChangeMbd),
    };
  } catch {
    return { enabled: true, ...DEFAULT_ALERT_CONFIG };
  }
}

function readSeenAlertIds() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(ALERT_SEEN_KEY) || "[]");
    return Array.isArray(stored) ? stored.filter(id => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function Meta({ observation, retrieved, frequency, source }) {
  return <div className="oil-meta">
    <span>OBSERVED <b>{unknown(observation)}</b></span>
    <span>RETRIEVED <b>{unknown(retrieved)}</b></span>
    <span>FREQUENCY <b>{unknown(frequency)}</b></span>
    <span>SOURCE <b>{unknown(source)}</b></span>
  </div>;
}

export default function OilObservationAlerts({ candidates = [], alertConfig = {} }) {
  const [alertPrefs, setAlertPrefs] = useState(readStoredPrefs);
  const [seenAlertIds, setSeenAlertIds] = useState(readSeenAlertIds);
  const apiAlertConfig = { ...DEFAULT_ALERT_CONFIG, ...alertConfig };
  const alertMinimums = {
    minimumInventoryChangeThousandBarrels: Math.max(apiAlertConfig.minimumInventoryChangeThousandBarrels, alertPrefs.minimumInventoryChangeThousandBarrels),
    minimumBalanceChangeMbd: Math.max(apiAlertConfig.minimumBalanceChangeMbd, alertPrefs.minimumBalanceChangeMbd),
    minimumOpecChangeMbd: Math.max(apiAlertConfig.minimumOpecChangeMbd, alertPrefs.minimumOpecChangeMbd),
  };
  const pendingAlerts = useMemo(() => filterOilAlerts(candidates, seenAlertIds, alertMinimums), [
    candidates, seenAlertIds,
    alertMinimums.minimumInventoryChangeThousandBarrels,
    alertMinimums.minimumBalanceChangeMbd,
    alertMinimums.minimumOpecChangeMbd,
  ]);

  const saveAlertPrefs = updates => {
    setAlertPrefs(current => {
      const next = { ...current, ...updates };
      try { window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(next)); } catch { /* preferences remain in component state */ }
      return next;
    });
  };
  const dismissAlert = id => {
    const stableId = String(id);
    setSeenAlertIds(current => {
      if (current.includes(stableId)) return current;
      const next = [...current, stableId];
      try { window.localStorage.setItem(ALERT_SEEN_KEY, JSON.stringify(next)); } catch { /* dismissal remains in component state */ }
      return next;
    });
  };

  return <section className="oil-alert-center" aria-labelledby="oil-alert-title">
    <div className="oil-alert-title-row">
      <div><span>OIL OBSERVATION ALERTS</span><h3 id="oil-alert-title">In-page notices only</h3>
        <small>Not email or push alerts. Existing external alerts are not integrated.</small></div>
      <label className="oil-alert-toggle"><input type="checkbox" checked={alertPrefs.enabled}
        onChange={event => saveAlertPrefs({ enabled: event.target.checked })} /> Enable in-page notices</label>
    </div>
    <p className="oil-alert-limits">Minimum thresholds can be raised above server defaults. Lowering a threshold cannot reveal candidates the API did not return.</p>
    <div className="oil-alert-thresholds">
      <label>Inventory change · thousand barrels
        <input type="number" min={apiAlertConfig.minimumInventoryChangeThousandBarrels} step="100"
          value={alertMinimums.minimumInventoryChangeThousandBarrels}
          onChange={event => saveAlertPrefs({ minimumInventoryChangeThousandBarrels: Math.max(apiAlertConfig.minimumInventoryChangeThousandBarrels, Number(event.target.value) || apiAlertConfig.minimumInventoryChangeThousandBarrels) })} />
        <small>Server minimum {fmt(apiAlertConfig.minimumInventoryChangeThousandBarrels, 0)}</small>
      </label>
      <label>Balance change · million barrels/day
        <input type="number" min={apiAlertConfig.minimumBalanceChangeMbd} step="0.05"
          value={alertMinimums.minimumBalanceChangeMbd}
          onChange={event => saveAlertPrefs({ minimumBalanceChangeMbd: Math.max(apiAlertConfig.minimumBalanceChangeMbd, Number(event.target.value) || apiAlertConfig.minimumBalanceChangeMbd) })} />
        <small>Server minimum {fmt(apiAlertConfig.minimumBalanceChangeMbd, 2)}</small>
      </label>
      <label>OPEC change · million barrels/day
        <input type="number" min={apiAlertConfig.minimumOpecChangeMbd} step="0.05"
          value={alertMinimums.minimumOpecChangeMbd}
          onChange={event => saveAlertPrefs({ minimumOpecChangeMbd: Math.max(apiAlertConfig.minimumOpecChangeMbd, Number(event.target.value) || apiAlertConfig.minimumOpecChangeMbd) })} />
        <small>Server minimum {fmt(apiAlertConfig.minimumOpecChangeMbd, 2)}</small>
      </label>
    </div>
    {alertPrefs.enabled ? pendingAlerts.length ? <div className="oil-alert-list" aria-live="polite">
      {pendingAlerts.map((candidate, index) => <article className="oil-alert-item" key={String(candidate.id)}>
        <div><span>{unknown(candidate.type)}</span><strong>{candidate.message || NA}</strong>
          <small>{valid(candidate.magnitude) ? `${fmt(candidate.magnitude)} ${candidate.unit || ""}` : NA}</small>
          <Meta observation={candidate.observation ? time(candidate.observation) : NA} retrieved={NA} frequency={NA} source={NA} />
          <small className="oil-alert-id">Stable event ID · {candidate.id}</small>
        </div>
        <button type="button" onClick={() => dismissAlert(candidate.id)} aria-label={`Dismiss oil notice ${index + 1}`}>Dismiss</button>
      </article>)}
    </div> : <div className="oil-alert-none">No unseen API-qualified oil observations.</div>
      : <div className="oil-alert-none">In-page oil notices are disabled. Existing external alerts are unchanged.</div>}
  </section>;
}
