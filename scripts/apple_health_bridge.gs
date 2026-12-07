// MacroScale Apple Health Cloud Bridge (Google Apps Script)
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

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.token !== SECRET_TOKEN) {
    return jsonOut({ ok: false, error: "Unauthorized" });
  }

  const props = PropertiesService.getScriptProperties();
  let days = {};
  try {
    days = JSON.parse(props.getProperty(STORE_KEY) || "{}");
  } catch (err) {
    days = {};
  }

  if (p.action === "get") {
    return jsonOut({ ok: true, days: days });
  }

  const activeKcal = parseNum(p.activeKcal || p.active);
  const restingKcal = parseNum(p.restingKcal || p.resting);
  const totalKcal = parseNum(p.totalKcal || p.total);
  const totalBurn = (activeKcal > 0 || restingKcal > 0)
    ? activeKcal + restingKcal
    : totalKcal;

  if (totalBurn <= 0) {
    return jsonOut({ ok: true, days: days });
  }

  const tz = Session.getScriptTimeZone() || "Europe/Helsinki";
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || ""))
    ? String(p.date)
    : Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");

  const updatedAt = Date.now();
  days[dateKey] = {
    activeKcal: activeKcal,
    restingKcal: restingKcal,
    totalBurn: totalBurn,
    updatedAt: updatedAt
  };

  const keys = Object.keys(days).sort();
  if (keys.length > 30) {
    for (let i = 0; i < keys.length - 30; i++) {
      delete days[keys[i]];
    }
  }
  props.setProperty(STORE_KEY, JSON.stringify(days));

  return jsonOut({
    ok: true,
    dateKey: dateKey,
    activeKcal: activeKcal,
    restingKcal: restingKcal,
    totalBurn: totalBurn,
    updatedAt: updatedAt
  });
}
