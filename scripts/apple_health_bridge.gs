// MacroScale Apple Health Cloud Bridge (Google Apps Script) v2
// Supports daily totals + optional hourly active energy & workout segments for Energiläge timeline.
// Copyright (c) 2026 Daniel Granström. All rights reserved.

const SECRET_TOKEN = "BYT_TILL_DITT_HEMLIGA_ORD";
const STORE_KEY = "macroscale_health_days";

function parseNum(v) {
  const n = Number(String(v || "").replace(/\s+/g, "").replace(",", "."));
  return isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseHourly(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const arr = raw.slice(0, 24).map(parseNum);
    while (arr.length < 24) arr.push(0);
    return arr.some(function (v) { return v > 0; }) ? arr : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parseHourly(parsed);
    if (parsed && typeof parsed === "object") {
      const arr = [];
      for (var h = 0; h < 24; h++) {
        var k2 = (h < 10 ? "0" : "") + h;
        arr.push(parseNum(parsed[k2] != null ? parsed[k2] : parsed[String(h)]));
      }
      return arr.some(function (v) { return v > 0; }) ? arr : null;
    }
  } catch (e) {}
  // Accept "HH=kcal" pairs (e.g. "07=45,17=310") from iOS Shortcuts Group by Hour
  if (s.indexOf("=") !== -1) {
    const arr = [];
    for (var i = 0; i < 24; i++) arr.push(0);
    const pairs = s.split(/[\s,;|]+/).filter(Boolean);
    for (var j = 0; j < pairs.length; j++) {
      var kv = pairs[j].split("=");
      if (kv.length === 2) {
        var hr = parseInt(kv[0], 10);
        if (isFinite(hr) && hr >= 0 && hr <= 23) {
          arr[hr] += parseNum(kv[1]);
        }
      }
    }
    return arr.some(function (v) { return v > 0; }) ? arr : null;
  }
  // Accept comma- or newline-separated 24 numbers (e.g. "0,0,0,12,45,...")
  const parts = s.split(/[\s,;]+/).filter(Boolean);
  if (parts.length > 0) {
    const arr = parts.slice(0, 24).map(parseNum);
    while (arr.length < 24) arr.push(0);
    return arr.some(function (v) { return v > 0; }) ? arr : null;
  }
  return null;
}

function parseWorkouts(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const clean = raw.map(function (w) {
      if (!w) return null;
      return {
        start: String(w.start || "").slice(0, 8),
        end: String(w.end || "").slice(0, 8),
        durationMin: parseNum(w.durationMin || w.duration),
        kcal: parseNum(w.kcal || w.energy),
        type: String(w.type || w.name || "").trim().slice(0, 40)
      };
    }).filter(function (w) { return w && w.start; });
    return clean.length > 0 ? clean.slice(0, 12) : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parseWorkouts(parsed);
  } catch (e) {}
  // Compact pipe format per line/semicolon: "17:15|18:10|55|380|Styrketräning"
  const rows = s.split(/[;\n]+/).map(function (r) { return r.trim(); }).filter(Boolean);
  const out = [];
  for (var i = 0; i < rows.length; i++) {
    const cols = rows[i].split("|");
    if (cols.length >= 1 && /^\d{1,2}:\d{2}/.test(cols[0].trim())) {
      out.push({
        start: cols[0].trim().slice(0, 5),
        end: cols[1] ? cols[1].trim().slice(0, 5) : "",
        durationMin: parseNum(cols[2]),
        kcal: parseNum(cols[3]),
        type: cols[4] ? cols[4].trim().slice(0, 40) : ""
      });
    }
  }
  return out.length > 0 ? out.slice(0, 12) : null;
}

function handleRequest(p, bodyObj) {
  const token = String((p && p.token) || (bodyObj && bodyObj.token) || "");
  if (token !== SECRET_TOKEN) {
    return jsonOut({ ok: false, error: "Unauthorized" });
  }

  const props = PropertiesService.getScriptProperties();
  let days = {};
  try {
    days = JSON.parse(props.getProperty(STORE_KEY) || "{}");
  } catch (err) {
    days = {};
  }

  if (p && p.action === "get") {
    return jsonOut({ ok: true, days: days });
  }

  const src = Object.assign({}, p || {}, bodyObj || {});
  const activeKcal = parseNum(src.activeKcal || src.active);
  const restingKcal = parseNum(src.restingKcal || src.resting);
  const totalKcal = parseNum(src.totalKcal || src.total);
  const hourlyActive = parseHourly(src.hourlyActive || src.hourly);
  const workouts = parseWorkouts(src.workouts);
  const totalBurn = (activeKcal > 0 || restingKcal > 0)
    ? activeKcal + restingKcal
    : totalKcal;

  if (totalBurn <= 0 && !hourlyActive && !workouts) {
    return jsonOut({ ok: true, days: days });
  }

  const tz = Session.getScriptTimeZone() || "Europe/Helsinki";
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(src.date || ""))
    ? String(src.date)
    : Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");

  const prev = days[dateKey] || {};
  const updatedAt = Date.now();
  const next = {
    activeKcal: activeKcal > 0 ? activeKcal : (prev.activeKcal || 0),
    restingKcal: restingKcal > 0 ? restingKcal : (prev.restingKcal || 0),
    totalBurn: totalBurn > 0 ? totalBurn : (prev.totalBurn || 0),
    updatedAt: updatedAt
  };
  if (hourlyActive) next.hourlyActive = hourlyActive;
  else if (prev.hourlyActive) next.hourlyActive = prev.hourlyActive;
  if (workouts) next.workouts = workouts;
  else if (prev.workouts) next.workouts = prev.workouts;

  days[dateKey] = next;

  const keys = Object.keys(days).sort();
  if (keys.length > 30) {
    for (let i = 0; i < keys.length - 30; i++) {
      delete days[keys[i]];
    }
  }
  props.setProperty(STORE_KEY, JSON.stringify(days));

  return jsonOut(Object.assign({ ok: true, dateKey: dateKey }, next));
}

function doGet(e) {
  return handleRequest((e && e.parameter) || {}, null);
}

function doPost(e) {
  let bodyObj = null;
  try {
    if (e && e.postData && e.postData.contents) {
      bodyObj = JSON.parse(e.postData.contents);
    }
  } catch (err) {
    bodyObj = null;
  }
  return handleRequest((e && e.parameter) || {}, bodyObj);
}
