"use strict";
/* Meteo Șantier / Site Weather — logica aplicației.
   Prognoză din mai multe modele Open-Meteo, consens zilnic, verdicte pentru lucrări.
   Totul rulează pe telefon: fără cont, fără server propriu. */

const API = "https://api.open-meteo.com/v1/forecast";
const ENS_API = "https://ensemble-api.open-meteo.com/v1/ensemble";
const GEO_API = "https://geocoding-api.open-meteo.com/v1/search";
const HOURLY = "temperature_2m,precipitation,snowfall,wind_speed_10m,wind_gusts_10m,wind_direction_10m,sunshine_duration,relative_humidity_2m,visibility,weather_code";
const CURRENT = "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,is_day";
const CACHE_MIN = 30;

// Temperatura solului: ICON și GFS dau suprafața și 6 cm, ECMWF stratul 0–7 cm.
const SOIL_SOURCES = [
  { id: "icon_seamless", vars: "soil_temperature_0cm,soil_temperature_6cm" },
  { id: "gfs_seamless", vars: "soil_temperature_0cm,soil_temperature_6cm" },
  { id: "ecmwf_ifs025", vars: "soil_temperature_0_to_7cm" }
];

const MODELS = [
  { id: "ecmwf_ifs025", name: "ECMWF IFS", org: "ECMWF" },
  { id: "ecmwf_aifs025_single", name: "ECMWF AIFS", org: "ECMWF · AI" },
  { id: "icon_seamless", name: "ICON", org: "DWD · DE" },
  { id: "gfs_seamless", name: "GFS", org: "NOAA · US" },
  { id: "meteofrance_seamless", name: "ARPEGE", org: "Météo-France · FR" },
  { id: "ukmo_seamless", name: "UKMO", org: "Met Office · UK" },
  { id: "gem_seamless", name: "GEM", org: "ECCC · CA" },
  { id: "jma_seamless", name: "JMA", org: "JMA · JP" },
  { id: "ncep_aigfs025", name: "AIGFS", org: "NOAA · AI" },
  { id: "cma_grapes_global", name: "GRAPES", org: "CMA · CN" },
  { id: "knmi_harmonie_arome_europe", name: "HARMONIE-NL", org: "KNMI · NL · 2–3 d" },
  { id: "dmi_harmonie_arome_europe", name: "HARMONIE-DK", org: "DMI · DK · 2–3 d" }
];
const ENS_MODELS = ["ecmwf_ifs025", "gfs025", "icon_seamless"];

const WORK_IDS = ["beton", "asfalt", "hidro", "fatada", "zidarie", "vopsire", "tamplarie", "acoperis", "macara", "sapaturi"];
const NEW_WORKS_V2 = ["zidarie", "vopsire", "tamplarie"];   // adăugate în dec. 2026; apar și celor care și-au ales deja lucrările

// Praguri standard, păstrate intern în unități metrice (°C, km/h, mm, %).
const LIMITS = {
  beton: [{ k: "tminWarn", u: "temp", d: 5 }, { k: "tminStop", u: "temp", d: 0 }],
  asfalt: [{ k: "tmaxOk", u: "temp", d: 10 }, { k: "tmaxStop", u: "temp", d: 5 }],
  hidro: [{ k: "tmin", u: "temp", d: 5 }],
  fatada: [{ k: "tmin", u: "temp", d: 5 }, { k: "rh", u: "pct", d: 85 }, { k: "gustWarn", u: "wind", d: 40 }, { k: "gustStop", u: "wind", d: 54 }],
  // zidărie: mortarul nu trebuie să înghețe; sub 5° cere aditivi sau protecție
  zidarie: [{ k: "tminWarn", u: "temp", d: 5 }, { k: "tminStop", u: "temp", d: 0 }, { k: "gustWarn", u: "wind", d: 50 }],
  // vopsire exterioară: majoritatea vopselelor cer peste 5–10° și aer nu prea umed (condens)
  vopsire: [{ k: "tminWarn", u: "temp", d: 8 }, { k: "tminStop", u: "temp", d: 5 }, { k: "rh", u: "pct", d: 85 }, { k: "gustWarn", u: "wind", d: 40 }],
  // montaj tâmplărie, geamuri, panouri: vântul pe suprafețe mari; spuma și siliconul cer peste ~5°
  tamplarie: [{ k: "tmin", u: "temp", d: 5 }, { k: "gustWarn", u: "wind", d: 36 }, { k: "gustStop", u: "wind", d: 50 }],
  acoperis: [{ k: "gustWarn", u: "wind", d: 36 }, { k: "gustStop", u: "wind", d: 50 }],
  macara: [{ k: "gustWarn", u: "wind", d: 36 }, { k: "gustStop", u: "wind", d: 54 }],
  sapaturi: [{ k: "rain3Warn", u: "precip", d: 10 }, { k: "rain3Stop", u: "precip", d: 25 }]
};
const limitLabelKey = (w, k) => (k === "gustWarn" || k === "gustStop") ? "lim_" + k : `lim_${w}_${k}`;

/* ---------- stocare locală ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};

/* ---------- limbă și unități implicite ---------- */
function navLangs() { return (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"]).map(String); }
function detectLang() {
  for (const l of navLangs()) {
    let b = l.toLowerCase().split("-")[0];
    if (b === "mo") b = "ro";
    if (LANGS.some(x => x[0] === b)) return b;
  }
  return "en";
}
function detectRegion() {
  for (const l of navLangs()) { const p = l.split("-"); if (p[1] && p[1].length === 2) return p[1].toUpperCase(); }
  return "";
}
// Unitățile implicite urmează țara în care se află locul; metric peste tot, cu excepțiile de mai jos.
// Ce alege utilizatorul în Setări are mereu prioritate.
function defaultUnits(cc) {
  cc = String(cc || "").toUpperCase();
  if (["US", "LR", "MM", "PR", "GU", "VI", "AS", "MP"].includes(cc)) return { temp: "F", wind: "mph", precip: "in" };
  if (cc === "GB") return { temp: "C", wind: "mph", precip: "mm" };
  return { temp: "C", wind: "kmh", precip: "mm" };
}
function defaultLimits() {
  const o = {};
  for (const w in LIMITS) { o[w] = {}; LIMITS[w].forEach(x => { o[w][x.k] = x.d; }); }
  return o;
}
function loadLimits() {
  const saved = store.get("ms.limits", {}), o = defaultLimits();
  for (const w in o) for (const k in o[w]) if (saved[w] && isFinite(saved[w][k])) o[w][k] = Number(saved[w][k]);
  return o;
}

const state = {
  langChoice: store.get("ms.lang", null),   // null = automat, după limba telefonului
  lang: null,
  userUnits: store.get("ms.units", {}),   // doar ce a ales utilizatorul
  units: null,
  limits: loadLimits(),
  loc: null, mode: null, results: [], ens: [], soil: [], status: {}, offset: 0, fetchedAt: 0,
  thr: Number(store.get("ms.thr", 1)) || 1, open: null, reqId: 0,
  hours: (() => { const h = store.get("ms.hours", null); return h && isFinite(h.from) && isFinite(h.to) && h.to > h.from ? h : { from: 7, to: 19 }; })(),
  works: (() => {
    let w = store.get("ms.works", null);
    if (!Array.isArray(w)) return WORK_IDS.slice();
    if (!store.get("ms.worksV2", false)) { w = w.concat(NEW_WORKS_V2.filter(id => !w.includes(id))); store.set("ms.works", w); store.set("ms.worksV2", true); }
    return w.filter(id => WORK_IDS.includes(id));
  })()
};
state.lang = (state.langChoice && LANGS.some(x => x[0] === state.langChoice)) ? state.langChoice : detectLang();
function applyUnits() { state.units = Object.assign(defaultUnits(state.loc && state.loc.cc), state.userUnits); }
applyUnits();
function locale() {
  return navLangs().find(l => l.toLowerCase().split("-")[0] === state.lang) || state.lang;
}

/* ---------- utilitare ---------- */
const isNum = v => typeof v === "number" && isFinite(v);
function median(arr) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
// cuantila q (0–1) a valorilor numerice, cu interpolare liniară; quantile(a, 0.5) = mediana
function quantile(arr, q) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const k = (a.length - 1) * q, f = Math.floor(k), c = Math.min(f + 1, a.length - 1);
  return a[f] + (a[c] - a[f]) * (k - f);
}
const minOf = arr => { const a = arr.filter(isNum); return a.length ? Math.min(...a) : null; };
const maxOf = arr => { const a = arr.filter(isNum); return a.length ? Math.max(...a) : null; };
const sumOf = arr => { const a = arr.filter(isNum); return a.length ? a.reduce((s, v) => s + v, 0) : null; };
function t(key, vars) {
  let s = (I18N[state.lang] && I18N[state.lang][key]) ?? I18N.en[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
  return s;
}
function fmt(x, dec = 0) {
  if (!isNum(x)) return "–";
  return x.toLocaleString(locale(), { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function stripKeys(obj, id) {
  const o = {}; const suf = "_" + id;
  for (const k in obj) o[k.endsWith(suf) ? k.slice(0, -suf.length) : k] = obj[k];
  return o;
}
function addDays(d, n) {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd) + n * 864e5).toISOString().slice(0, 10);
}
function circMean(degs, weights) {
  let x = 0, y = 0, n = 0;
  degs.forEach((d, i) => {
    if (!isNum(d)) return;
    const w = weights && isNum(weights[i]) ? Math.max(weights[i], 0.1) : 1;
    x += Math.cos(d * Math.PI / 180) * w; y += Math.sin(d * Math.PI / 180) * w; n++;
  });
  if (!n) return null;
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
function covers(hours, key) {
  const hs = hours.filter(h => isNum(h[key])).map(h => h.hr);
  return hs.length >= 4 && Math.min(...hs) <= 3 && Math.max(...hs) >= 21;
}
function dirLabel(deg) {
  if (!isNum(deg)) return "";
  return t("dirs").split(",")[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

/* ---------- unități ---------- */
const WIND_LABEL = { kmh: "km/h", ms: "m/s", mph: "mph" };
const toUser = {
  temp: c => state.units.temp === "F" ? c * 9 / 5 + 32 : c,
  wind: k => state.units.wind === "ms" ? k / 3.6 : state.units.wind === "mph" ? k / 1.609344 : k,
  precip: mm => state.units.precip === "in" ? mm / 25.4 : mm,
  snow: cm => state.units.precip === "in" ? cm / 2.54 : cm,
  pct: v => v
};
const fromUser = {
  temp: v => state.units.temp === "F" ? (v - 32) * 5 / 9 : v,
  wind: v => state.units.wind === "ms" ? v * 3.6 : state.units.wind === "mph" ? v * 1.609344 : v,
  precip: v => state.units.precip === "in" ? v * 25.4 : v,
  pct: v => v
};
const unitLabel = {
  temp: () => "°" + state.units.temp, wind: () => WIND_LABEL[state.units.wind],
  precip: () => state.units.precip === "in" ? "in" : "mm", snow: () => state.units.precip === "in" ? "in" : "cm", pct: () => "%"
};
function fmtT(c) { if (!isNum(c)) return "–"; const r = Math.round(toUser.temp(c)); return (r === 0 ? 0 : r) + "°"; }
function fmtW(k) { return isNum(k) ? `${fmt(toUser.wind(k))} ${unitLabel.wind()}` : "–"; }
function precipDec(mm) { return state.units.precip === "in" ? 2 : (mm < 10 ? 1 : 0); }
function fmtP(mm) { return isNum(mm) ? `${fmt(toUser.precip(mm), precipDec(mm))} ${unitLabel.precip()}` : "–"; }
function fmtPn(mm) { return isNum(mm) ? fmt(toUser.precip(mm), state.units.precip === "in" ? 2 : 1) : "–"; }
function fmtS(cm) { return isNum(cm) ? `${fmt(toUser.snow(cm), state.units.precip === "in" ? 1 : 0)} ${unitLabel.snow()}` : "–"; }

/* ---------- agregare pe zile (din datele orare ale fiecărui model) ---------- */
function aggregate(h) {
  const days = new Map();
  (h.time || []).forEach((tm, i) => {
    const d = tm.slice(0, 10), hr = +tm.slice(11, 13);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push({
      hr, t: h.temperature_2m?.[i], p: h.precipitation?.[i], s: h.snowfall?.[i],
      w: h.wind_speed_10m?.[i], g: h.wind_gusts_10m?.[i], dir: h.wind_direction_10m?.[i], sun: h.sunshine_duration?.[i],
      rh: h.relative_humidity_2m?.[i], vis: h.visibility?.[i], wc: h.weather_code?.[i]
    });
  });
  const out = {};
  for (const [d, H] of days) {
    const ok = covers(H, "p");
    out[d] = {
      date: d, ok, hours: H,
      tmin: covers(H, "t") ? minOf(H.map(x => x.t)) : null,
      tmax: covers(H, "t") ? maxOf(H.map(x => x.t)) : null,
      precip: ok ? sumOf(H.map(x => x.p)) : null,
      snow: ok ? sumOf(H.map(x => x.s)) : null,
      gust: covers(H, "g") ? maxOf(H.map(x => x.g)) : null,
      wind: covers(H, "w") ? maxOf(H.map(x => x.w)) : null,
      dir: circMean(H.map(x => x.dir), H.map(x => x.w)),
      sun: covers(H, "sun") ? sumOf(H.map(x => x.sun)) / 3600 : null,
      rh: median(H.filter(x => x.hr >= 8 && x.hr <= 18).map(x => x.rh))
    };
  }
  return out;
}

function aggregateEns(h) {
  // { "YYYY-MM-DD": { hrs: [ore], m: [[valori orare] pentru fiecare membru] } }
  const keys = Object.keys(h).filter(k => /^precipitation(_member\d+)?$/.test(k));
  const out = {};
  (h.time || []).forEach((tm, i) => {
    const d = tm.slice(0, 10), hr = +tm.slice(11, 13);
    const o = out[d] || (out[d] = { hrs: [], m: keys.map(() => []) });
    o.hrs.push(hr);
    keys.forEach((k, j) => { const v = h[k][i]; o.m[j].push(isNum(v) ? v : null); });
  });
  return out;
}

/* ---------- intervalul de calcul: ziua întreagă, 00–24 ---------- */
// Pentru azi contează doar orele care au rămas: ploaia de noapte nu face „ploioasă” restul zilei.
const DRIZZLE = 0.2;   // mm/h: sub acest prag modelele dau des „burniță” care nu cade; nu o numărăm ca ploaie
const WET_HOUR = 0.5;  // mm/h: ploaie în vederea oră cu oră; între DRIZZLE și WET_HOUR apare ca burniță posibilă
// Ceață într-o oră, pentru un model: vizibilitate sub 1 km, cod de ceață, sau aer saturat (≥99%) cu vânt slab.
// Calibrat pe observațiile de ceață ale stației Chișinău; o oră e „cu ceață” dacă o dă cel puțin o treime din modele.
const FOG_FRAC = 1 / 3;
function fogHour(x) {
  if (!x || (isNum(x.p) && x.p >= DRIZZLE)) return false;
  if (isNum(x.vis) && x.vis < 1000) return true;
  if (x.wc === 45 || x.wc === 48) return true;
  return isNum(x.rh) && x.rh >= 99 && isNum(x.w) && x.w <= 12;
}
function fogByHour(date) {
  const out = [];
  for (let h = 0; h < 24; h++) {
    let n = 0, f = 0;
    state.results.forEach(r => { const d = r.days[date]; const x = d && d.hours.find(y => y.hr === h); if (!x || !isNum(x.rh) && !isNum(x.vis)) return; n++; if (fogHour(x)) f++; });
    out.push({ h, n, f, frac: n ? f / n : 0 });
  }
  return out;
}
function nowHour() { return new Date(Date.now() + state.offset * 1000).getUTCHours(); }
// Precipitațiile Open-Meteo de la ora H sunt suma orei precedente (H-1 → H),
// deci intervalul [h, h+1) se citește din înregistrarea h+1 (23–24 = ora 00 a zilei următoare).
function slotsFor(date) {
  const from = date === todayStr() ? nowHour() : 0;
  const out = [];
  for (let h = from + 1; h <= 24; h++) out.push({ off: h === 24 ? 1 : 0, hr: h % 24 });
  return out;
}
function winAgg(days, date, slots) {
  const H = [];
  slots.forEach(sl => {
    const d = days[sl.off ? addDays(date, 1) : date]; if (!d) return;
    const x = d.hours.find(y => y.hr === sl.hr); if (x) H.push(x);
  });
  const P = H.filter(x => isNum(x.p));
  const ok = P.length >= Math.max(1, Math.ceil(slots.length / 4));
  return {
    ok, p: ok ? (sumOf(P.map(x => x.p >= DRIZZLE ? x.p : 0)) || 0) : null, s: ok ? (sumOf(H.map(x => x.s)) || 0) : null,
    g: maxOf(H.map(x => x.g)), tmin: minOf(H.map(x => x.t)), tmax: maxOf(H.map(x => x.t)), rh: median(H.map(x => x.rh))
  };
}
function ensWindow(date, slots, thr) {
  const sums = [], need = Math.max(1, Math.ceil(slots.length / 4));
  state.ens.forEach(e => {
    const d0 = e.days[date], d1 = e.days[addDays(date, 1)];
    if (!d0 || !d0.m) return;
    d0.m.forEach((_, j) => {
      let sum = 0, c = 0;
      slots.forEach(sl => {
        const D = sl.off ? d1 : d0; if (!D || !D.m || !D.m[j]) return;
        const i = D.hrs.indexOf(sl.hr); if (i < 0) return;
        const v = D.m[j][i]; if (isNum(v)) { sum += v >= DRIZZLE ? v : 0; c++; }
      });
      if (c >= need) sums.push(sum);
    });
  });
  return sums.length >= 20 ? { p: sums.filter(v => v >= thr).length / sums.length, n: sums.length } : null;
}

function aggregateSoil(h) {
  const s0k = h.soil_temperature_0cm ? "soil_temperature_0cm" : "soil_temperature_0_to_7cm";
  const s6k = h.soil_temperature_6cm ? "soil_temperature_6cm" : "soil_temperature_0_to_7cm";
  const byDay = {};
  (h.time || []).forEach((tm, i) => {
    const d = tm.slice(0, 10), hr = +tm.slice(11, 13);
    (byDay[d] = byDay[d] || []).push({ hr, s0: h[s0k]?.[i], s6: h[s6k]?.[i] });
  });
  const out = {};
  for (const d in byDay) {
    const H = byDay[d];
    out[d] = { s0: covers(H, "s0") ? minOf(H.map(x => x.s0)) : null, s6: covers(H, "s6") ? minOf(H.map(x => x.s6)) : null };
  }
  return out;
}

/* ---------- consens pe o zi ---------- */
// Ce se vede ACUM (radar sau observația meteo curentă). Modelele subestimează des ploaia în curs
// (03.11: radarul arăta ploaie puternică, modelele dădeau 0,1–0,3 mm/h), așa că pentru azi realitatea are întâietate.
function rainNow() {
  const R = state.radar;
  if (R && R.nc && R.frame && Date.now() - R.frame < 35 * 60 * 1000) {
    const age = (Date.now() - R.frame) / 60000;
    const next = R.nc.filter(s => s.L > age - RADAR_STEP && s.L <= age + 60);   // pasul care conține „acum”, plus ora următoare
    const wetN = next.filter(s => s.p != null && s.p >= 0.3).length;
    if (next.length && next[0].p >= 0.3 && wetN >= 2) return { src: "radar", heavy: next[0].dbz >= 30 };
  }
  const n = state.now || {}, wc = n.weather_code;
  if ((isNum(n.precipitation) && n.precipitation >= 0.3) || (isNum(wc) && ((wc >= 61 && wc <= 67) || (wc >= 80 && wc <= 82) || wc >= 95))) return { src: "obs", heavy: isNum(n.precipitation) && n.precipitation >= 2 };
  return null;
}
// Pragul de vot pentru ploaie, după câte zile înainte e ziua (0 = azi). Verificarea pe 90 de zile la 9 stații
// (tools/verify_leadtime.py, sept.–dec. 2026) a arătat că regula „jumătate din modele” pierde multe ploi peste 2+ zile:
// modelele nu cad de acord asupra orei, iar votul se împrăștie. Pragurile de mai jos au fost alese să dea cam tot atâtea
// zile „cu ploaie” câte au fost în realitate, și verificate separat pe fiecare jumătate a perioadei.
// Ziua 4: ploi prinse 40% → 57%; ziua 7: 21% → 44% (alarmele false cresc puțin). Zilele 0–1 rămân la 50%.
// Ponderarea modelelor după precizie a fost testată și nu a adus câștig, așa că toate modelele votează egal.
const RAIN_VOTE = [0.5, 0.5, 0.4, 0.35, 0.3];
function leadDays(date) {
  const [y1, m1, d1] = date.split("-").map(Number), [y0, m0, d0] = todayStr().split("-").map(Number);
  return Math.max(0, Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y0, m0 - 1, d0)) / 864e5));
}
// Transformă fracția de modele cu ploaie într-un scor 0–1 în care pragul zilei ajunge la 0,5,
// așa că toate regulile de mai jos (≥ 0,25 nesigur, ≥ 0,5 probabil, ≥ 0,75 sigur) se raportează la pragul corect.
function voteScore(fr, date) {
  if (!isNum(fr)) return fr;
  const th = RAIN_VOTE[Math.min(leadDays(date), RAIN_VOTE.length - 1)];
  return fr <= th ? 0.5 * fr / th : 0.5 + 0.5 * (fr - th) / (1 - th);
}
function consensus(date) {
  const c = consensusModels(date);
  const now = c.isToday && c.n ? rainNow() : null;
  if (now) { c.nowRain = now; c.fracModels = c.frac; c.frac = Math.max(c.frac, 0.8); c.fracDay = c.fracDay == null ? null : Math.max(c.fracDay, 0.8); }
  return c;
}
function consensusModels(date) {
  const thr = state.thr, slots = slotsFor(date);
  const isToday = date === todayStr(), nowH = nowHour();
  // ploaia de azi dinainte de ora curentă (după modele), afișată separat
  const earlier = isToday && nowH > 0 ? median(state.results.map(r => {
    const d = r.days[date]; if (!d) return null;
    const H = d.hours.filter(x => x.hr < nowH && isNum(x.p));
    return H.length ? H.reduce((a, x) => a + (x.p >= DRIZZLE ? x.p : 0), 0) : null;
  })) : null;
  const Wall = state.results.map(r => winAgg(r.days, date, slots));
  const W = Wall.filter(w => w.ok);
  const n = W.length;
  const kinds = W.map(w => (isNum(w.s) && w.s >= 0.5) ? "s" : (w.p >= thr ? "r" : ""));
  const wet = kinds.filter(k => k).length;
  const snowy = kinds.filter(k => k === "s").length;
  const tRows = state.results.map(r => r.days[date]).filter(Boolean);
  const ens = ensWindow(date, slots, thr);
  // aceeași numărătoare doar pentru ziua de lucru 07–19: ploaia căzută numai noaptea nu oprește lucrul de zi
  // (verificarea pe 45 de zile cu stația: 5 din 16 zile „interzis” erau uscate pe timpul zilei)
  const dslots = slots.filter(sl => !sl.off && sl.hr >= 8 && sl.hr <= 19);
  const WD = dslots.length >= 3 ? state.results.map(r => winAgg(r.days, date, dslots)).filter(w => w.ok) : [];
  const fracDay = WD.length >= 3 ? WD.filter(w => (isNum(w.s) && w.s >= 0.5) || w.p >= thr).length / WD.length : null;
  return {
    fracDay: voteScore(fracDay, date),
    date, isToday, fromHour: isToday ? nowH : 0, earlier, n, wet, snowy, kinds: kinds.slice().sort((a, b) => (b === "s") - (a === "s") || (b === "r") - (a === "r")),
    frac: n ? voteScore(wet / n, date) : 0, fracRaw: n ? wet / n : 0, snowFrac: n ? snowy / n : 0,
    // temperaturile zilei întregi: înghețul de noapte contează pentru beton și fațade.
    // Minima: cuantila 25% a modelelor, nu mediana. Verificarea pe 90 de zile la 9 stații (tools/verify_leadtime.py)
    // a arătat că mediana dă nopțile cu ~0,7° prea calde; cuantila 25% are abatere ~0° și prinde mai multe înghețuri.
    tmin: quantile(tRows.map(r => r.tmin), 0.25), tmax: median(tRows.map(r => r.tmax)),
    wtmax: median(Wall.map(w => w.tmax)),
    wtmin: quantile(Wall.map(w => w.tmin), 0.25),   // minima orelor rămase (pentru azi: fără dimineața trecută)
    precipWet: median(W.filter(w => w.p >= thr).map(w => w.p)),
    pRest: median(W.map(w => w.p)),
    snow: median(W.filter(w => w.s >= 0.5).map(w => w.s)),
    gust: median(Wall.map(w => w.g)), dayGust: median(tRows.map(r => r.gust)), wind: median(tRows.map(r => r.wind)),
    // pentru macara și acoperiș (siguranță): cuantila 75% a rafalelor. Pe 90 de zile a prins 82% din zilele
    // cu rafale ≥ 50 km/h la o zi înainte, față de 73% cu mediana (cu mai multe opriri de precauție).
    gustSafe: quantile(Wall.map(w => w.g), 0.75),
    dir: circMean(tRows.map(r => r.dir)), sun: median(tRows.map(r => r.sun)),
    rh: median(Wall.map(w => w.rh)),
    soil0: median(state.soil.map(s => s.days[date]?.s0)),
    soil6: median(state.soil.map(s => s.days[date]?.s6)),
    prevPrecip: median(state.results.map(r => { const p = r.days[addDays(date, -1)]; return p && p.ok ? p.precip : null; })),
    rain3: median(state.results.map(r => {
      const ds = [0, -1, -2].map(k => r.days[addDays(date, k)]);
      return ds.every(x => x && x.ok) ? ds.reduce((s, x) => s + x.precip, 0) : null;
    })),
    ensProb: ens ? ens.p : null, ensN: ens ? ens.n : 0,
    ...(() => {
      const fh0 = fogByHour(date).filter(x => x.h >= (isToday ? nowH : 0) && x.n && x.frac >= FOG_FRAC);
      const fh = fh0.filter(x => fh0.some(y => Math.abs(y.h - x.h) === 1));   // doar ore din șiruri de ≥ 2 ore
      if (!fh.length) return { fog: null };
      const a = fh[0].h, b = fh[fh.length - 1].h + 1;
      return { fog: { from: a, to: b, hours: fh.length, frac: Math.max(...fh.map(x => x.frac)), label: `${String(a).padStart(2, "0")}–${String(b % 24 === 0 && b === 24 ? 24 : b).padStart(2, "0")}` } };
    })()
  };
}

function rainText(c) {
  if (!c.n) return t("rt_nodata");
  if (c.nowRain) return t(c.nowRain.src === "radar" ? "rt_nowRadar" : "rt_nowObs");
  if (c.snowFrac >= 0.5) return t("rt_snow");
  if (c.frac >= 0.75) return t("rt_certain");
  if (c.frac >= 0.5) return t("rt_likely");
  if (c.frac >= 0.25) return t("rt_unsure");
  if (c.wet > 0) return t("rt_unlikely");
  return t("rt_dry");
}

/* ---------- verdicte pentru lucrări ---------- */
function judgeWorks(c) {
  const N = isNum, f = c.frac, g = c.gust, L = state.limits;
  const res = {};
  const pr = c.nowRain ? t(c.nowRain.src === "radar" ? "r_rainNowRadar" : "r_rainNowObs") : t("r_rainModels", { wet: c.wet, n: c.n });
  // „nu” pentru ploaie doar dacă plouă și ziua; ploaia doar de noapte → „cu atenție” (acoperiți lucrarea proaspătă)
  const rainStop = f >= 0.6 && (c.fracDay == null || c.fracDay >= 0.4);
  const rainNight = f >= 0.6 && !rainStop;
  const pn = t("r_rainNight");
  const pick = (id, rules, okText) => {
    // al 4-lea element „true”: regula ține de toată ziua (îngheț noaptea, sol înghețat, zăpadă, teren îmbibat),
    // așa că nu există fereastră de lucru în ziua aceea, oricât de bune ar fi orele
    for (const [cond, level, reason, day] of rules) if (cond) { res[id] = { level, reason, day: !!day }; return; }
    res[id] = { level: "ok", reason: okText };
  };
  const T = x => fmtT(x);
  pick("beton", [
    [N(c.tmin) && c.tmin < L.beton.tminStop, "stop", t("r_frostNight", { t: T(c.tmin) }), true],
    [N(c.soil6) && c.soil6 < 0, "stop", t("r_soil6Frozen", { t: T(c.soil6) }), true],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [N(c.tmin) && c.tmin < L.beton.tminWarn, "warn", t("r_lowCold", { t: T(c.tmin) })],
    [N(c.soil0) && c.soil0 < 0, "warn", t("r_soil0Frozen", { t: T(c.soil0) })],
    [f >= 0.3, "warn", pr]
  ], t("r_betonOk", { t: T(c.tmin) }));
  const tw = N(c.wtmax) ? c.wtmax : c.tmax;   // maxima în orele de lucru
  pick("asfalt", [
    [N(tw) && tw < L.asfalt.tmaxStop, "stop", t("r_highBelow", { t: T(tw), lim: T(L.asfalt.tmaxStop) })],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [N(tw) && tw < L.asfalt.tmaxOk, "warn", t("r_asfaltThick", { t: T(tw), lim: T(L.asfalt.tmaxOk) })],
    [N(c.soil0) && c.soil0 < 0, "warn", t("r_baseFrozen", { t: T(c.soil0) })],
    [N(c.tmin) && c.tmin < 0, "warn", t("r_frostColdMorning")],
    [f >= 0.25, "warn", pr]
  ], t("r_asfaltOk", { t: T(tw) }));
  pick("hidro", [
    [N(c.tmax) && c.tmax < 0, "stop", t("r_hardFrost", { t: T(c.tmax) })],
    [c.snowFrac >= 0.5, "stop", t("r_snow"), true],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [f >= 0.25, "warn", pr],
    [N(c.earlier) && c.earlier >= 1, "warn", t("r_wetToday", { v: fmtP(c.earlier) })],
    [N(c.prevPrecip) && c.prevPrecip >= state.thr, "warn", t("r_wetYesterday", { v: fmtP(c.prevPrecip) })],
    [!!c.fog, "warn", c.fog ? t("r_fogDamp", { h: c.fog.label }) : ""],
    [N(c.tmin) && c.tmin < L.hidro.tmin, "warn", t("r_coldAdhesion", { t: T(c.tmin) })]
  ], t("r_hidroOk"));
  pick("fatada", [
    [N(c.tmin) && c.tmin < 0, "stop", t("r_frostNight", { t: T(c.tmin) }), true],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [N(g) && g >= L.fatada.gustStop, "stop", t("r_gusts", { v: fmtW(g) })],
    [N(c.tmin) && c.tmin < L.fatada.tmin, "warn", t("r_lowBelow", { t: T(c.tmin), lim: T(L.fatada.tmin) })],
    [f >= 0.25, "warn", pr],
    [N(c.earlier) && c.earlier >= 1, "warn", t("r_wetToday", { v: fmtP(c.earlier) })],
    [N(c.rh) && c.rh >= L.fatada.rh, "warn", t("r_humid", { v: fmt(c.rh) })],
    [!!c.fog, "warn", c.fog ? t("r_fogDamp", { h: c.fog.label }) : ""],
    [N(g) && g >= L.fatada.gustWarn, "warn", t("r_gusts", { v: fmtW(g) })]
  ], t("r_fatadaOk", { lim: T(L.fatada.tmin) }));
  pick("zidarie", [
    [N(c.tmin) && c.tmin < L.zidarie.tminStop, "stop", t("r_mortarFrost", { t: T(c.tmin) }), true],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [N(c.tmin) && c.tmin < L.zidarie.tminWarn, "warn", t("r_lowCold", { t: T(c.tmin) })],
    [f >= 0.3, "warn", pr],
    [N(g) && g >= L.zidarie.gustWarn, "warn", t("r_wallWind", { v: fmtW(g) })]
  ], t("r_betonOk", { t: T(c.tmin) }));
  pick("vopsire", [
    [N(c.tmin) && c.tmin < L.vopsire.tminStop, "stop", t("r_lowBelow", { t: T(c.tmin), lim: T(L.vopsire.tminStop) })],
    [rainStop, "stop", pr],
    [rainNight, "warn", pn],
    [f >= 0.25, "warn", pr],
    [N(c.earlier) && c.earlier >= 1, "warn", t("r_wetToday", { v: fmtP(c.earlier) })],
    [N(c.tmin) && c.tmin < L.vopsire.tminWarn, "warn", t("r_lowBelow", { t: T(c.tmin), lim: T(L.vopsire.tminWarn) })],
    [N(c.rh) && c.rh >= L.vopsire.rh, "warn", t("r_humid", { v: fmt(c.rh) })],
    [!!c.fog, "warn", c.fog ? t("r_fogDamp", { h: c.fog.label }) : ""],
    [N(g) && g >= L.vopsire.gustWarn, "warn", t("r_gusts", { v: fmtW(g) })]
  ], t("r_fatadaOk", { lim: T(L.vopsire.tminWarn) }));
  // acoperiș și macara: rafala „de siguranță” (cuantila 75%), vezi consensusModels
  const gs = N(c.gustSafe) ? c.gustSafe : g;
  pick("acoperis", [
    [N(gs) && gs >= L.acoperis.gustStop, "stop", t("r_gusts", { v: fmtW(gs) })],
    [c.snowFrac >= 0.5, "stop", t("r_snowRoof"), true],
    [N(gs) && gs >= L.acoperis.gustWarn, "warn", t("r_gusts", { v: fmtW(gs) })],
    [N(c.tmin) && c.tmin < 0, "warn", t("r_ice")],
    [f >= 0.5, "warn", t("r_slippery")],
    [!!c.fog, "warn", c.fog ? t("r_fogVis", { h: c.fog.label }) : ""]
  ], N(gs) ? t("r_gusts", { v: fmtW(gs) }) : t("r_calmWind"));
  pick("tamplarie", [
    [N(gs) && gs >= L.tamplarie.gustStop, "stop", t("r_gusts", { v: fmtW(gs) })],
    [rainStop, "warn", pr],
    [N(gs) && gs >= L.tamplarie.gustWarn, "warn", t("r_gusts", { v: fmtW(gs) })],
    [N(c.tmin) && c.tmin < L.tamplarie.tmin, "warn", t("r_sealCold", { t: T(c.tmin) })],
    [f >= 0.5, "warn", pr]
  ], N(gs) ? t("r_gusts", { v: fmtW(gs) }) : t("r_calmWind"));
  if (N(gs)) pick("macara", [
    [gs >= L.macara.gustStop, "stop", t("r_craneStop", { v: fmtW(gs) })],
    [gs >= L.macara.gustWarn, "warn", t("r_craneWarn", { v: fmtW(gs) })],
    [!!c.fog, "warn", c.fog ? t("r_fogVis", { h: c.fog.label }) : ""]
  ], t("r_gusts", { v: fmtW(gs) }));
  else res.macara = { level: "na", reason: t("r_noGustData") };
  // ploaia de azi (deja căzută + cât mai vine) contează pentru teren, nu doar suma pe 3 zile
  const today = (N(c.earlier) ? c.earlier : 0) + (N(c.pRest) ? c.pRest : 0);
  pick("sapaturi", [
    [N(c.rain3) && c.rain3 >= L.sapaturi.rain3Stop, "stop", t("r_waterlogged", { v: fmtP(c.rain3) }), true],
    [today >= 10, "stop", t("r_mudToday", { v: fmtP(today) }), true],
    [f >= 0.5, "warn", pr],
    [today >= 2, "warn", t("r_mudToday", { v: fmtP(today) })],
    [N(c.rain3) && c.rain3 >= L.sapaturi.rain3Warn, "warn", t("r_mud", { v: fmtP(c.rain3) })],
    [N(c.prevPrecip) && c.prevPrecip >= 5, "warn", t("r_wetYesterday", { v: fmtP(c.prevPrecip) })],
    [N(c.soil6) && c.soil6 < 0, "warn", t("r_groundFrozen", { t: T(c.soil6) })]
  ], N(c.rain3) ? t("r_rain3", { v: fmtP(c.rain3) }) : t("r_noRain"));
  return res;
}
/* ---------- ferestre de lucru pe ore ---------- */
// Pentru fiecare lucrare: cel mai lung șir de ore (în programul de lucru din Setări) în care condițiile sunt bune
// oră cu oră: fără ploaie la majoritatea modelelor, temperatura peste pragul de atenție, rafale sub prag.
// Rafalele pentru macara, acoperiș și tâmplărie folosesc cuantila 75%, ca verdictul zilei.
const WIN_RAIN = 0.3;   // șansa orară de ploaie (modele cu ploaie + jumătate din cele cu burniță) sub care ora e „uscată”
function hourOk(w, x) {
  const L = state.limits, dry = x.chance < WIN_RAIN, T = x.t, G = x.g, G75 = isNum(x.g75) ? x.g75 : x.g;
  const tOk = lim => !isNum(T) || T >= lim, gOk = (g, lim) => !isNum(g) || g < lim;
  switch (w) {
    case "beton": return dry && tOk(L.beton.tminWarn);
    case "asfalt": return dry && tOk(L.asfalt.tmaxOk);
    case "hidro": return dry && tOk(L.hidro.tmin);
    case "fatada": return dry && tOk(L.fatada.tmin) && gOk(G, L.fatada.gustWarn);
    case "zidarie": return dry && tOk(L.zidarie.tminWarn) && gOk(G, L.zidarie.gustWarn);
    case "vopsire": return dry && tOk(L.vopsire.tminWarn) && gOk(G, L.vopsire.gustWarn);
    case "tamplarie": return x.chance < 0.5 && tOk(L.tamplarie.tmin) && gOk(G75, L.tamplarie.gustWarn);
    case "acoperis": return x.chance < 0.5 && gOk(G75, L.acoperis.gustWarn);
    case "macara": return gOk(G75, L.macara.gustWarn);
    case "sapaturi": return dry;
  }
  return false;
}
function workWindows(date, J) {
  const H = hourly(date), from0 = state.hours.from, to = state.hours.to;
  const from = date === todayStr() ? Math.max(from0, nowHour() + 1) : from0;
  const out = {};
  for (const w in J) {
    const j = J[w];
    // „nu” pentru toată ziua: nu sugerăm ore (ar contrazice verdictul); la fel dacă ziua de lucru s-a terminat
    if (!j || j.level === "na" || j.level === "stop" || j.day || from >= to) { out[w] = null; continue; }
    let best = null, start = null;
    for (let h = from; h <= to; h++) {
      const x = H[h], ok = h < to && x && x.n && hourOk(w, x);
      if (ok && start === null) start = h;
      if (!ok && start !== null) { if (!best || h - start > best.b - best.a) best = { a: start, b: h }; start = null; }
    }
    const full = best && best.a === from && best.b === to;
    // toată ziua bună oră cu oră, dar verdictul e „cu atenție”: motivul ține de zi (sol ud, minima nopții), nu de ore
    if (full && j.level !== "ok") { out[w] = null; continue; }
    out[w] = best && best.b - best.a >= 2 ? { a: best.a, b: best.b, full, rest: full && from > from0 } : (best ? null : { none: true });
  }
  return out;
}
const hh = h => String(h).padStart(2, "0");
function winText(win) {
  if (!win) return "";
  if (win.none) return t("win_none", { a: hh(state.hours.from), b: hh(state.hours.to) });
  return t(win.rest ? "win_rest" : win.full ? "win_all" : "win_good", { a: hh(win.a), b: hh(win.b) });
}
const LEVEL_SYM = { ok: "✓", warn: "!", stop: "✕", na: "–" };
const lvl = l => t("lvl_" + l);
const activeWorks = () => WORK_IDS.filter(id => state.works.includes(id));

/* ---------- oră cu oră ---------- */
function hourly(date) {
  const res = [];
  for (let h = 0; h < 24; h++) {
    let n = 0, wet = 0, snow = 0, drz = 0; const temps = [], gusts = [], amts = [];
    state.results.forEach(r => {
      const d = r.days[date]; if (!d) return;
      const t0 = d.hours.find(y => y.hr === h);                     // temperatura: valoarea de la începutul orei
      const nd = h === 23 ? r.days[addDays(date, 1)] : d;           // ploaia și rafalele: înregistrarea de la sfârșitul orei
      const x = nd && nd.hours.find(y => y.hr === (h + 1) % 24);
      if (!x || !isNum(x.p)) return;
      n++;
      if (isNum(x.s) && x.s >= 0.1) { wet++; snow++; } else if (x.p >= WET_HOUR) wet++; else if (x.p >= DRIZZLE) drz++;
      amts.push(x.p);
      if (t0 && isNum(t0.t)) temps.push(t0.t);
      if (isNum(x.g)) gusts.push(x.g);
    });
    // șansa de ploaie pentru linie: modele cu ploaie, plus jumătate din cele cu burniță
    res.push({ h, n, wet, snow, drz, frac: n ? wet / n : 0, dfrac: n ? drz / n : 0, chance: n ? (wet + drz / 2) / n : 0, amt: median(amts), t: median(temps), g: median(gusts), g75: quantile(gusts, 0.75) });
  }
  return res;
}

/* ---------- pictograme ---------- */
const ICON = {
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
  cloud: '<path d="M7 18.5h10.2a4 4 0 0 0 .4-7.98A6 6 0 0 0 6 11.3a3.6 3.6 0 0 0 1 7.2z"/>',
  part: '<path d="M8.5 3v1.6M3 8.5h1.6M4.6 4.6l1.1 1.1M12.4 4.6l-1.1 1.1"/><path d="M5.6 10.6a3.4 3.4 0 0 1 5.9-3"/><path d="M9 20h8.6a3.4 3.4 0 0 0 .3-6.8 5.1 5.1 0 0 0-9.8.8A3 3 0 0 0 9 20z"/>',
  rain: '<path d="M7 15h10.2a4 4 0 0 0 .4-7.98A6 6 0 0 0 6 7.8a3.6 3.6 0 0 0 1 7.2z"/><path d="M8.5 18l-1 2.5M12.5 18l-1 2.5M16.5 18l-1 2.5"/>',
  shower: '<path d="M7 15h10.2a4 4 0 0 0 .4-7.98A6 6 0 0 0 6 7.8a3.6 3.6 0 0 0 1 7.2z"/><path d="M12.5 18l-1 2.5"/>',
  snow: '<path d="M7 14.5h10.2a4 4 0 0 0 .4-7.98A6 6 0 0 0 6 7.3a3.6 3.6 0 0 0 1 7.2z"/><path d="M8 18.5h.01M12 18.5h.01M16 18.5h.01M10 21h.01M14 21h.01" stroke-width="2.6"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3"/>',
  sunS: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>',
  drops: '<path d="M12 3.5s5.5 6 5.5 10a5.5 5.5 0 0 1-11 0c0-4 5.5-10 5.5-10z"/>',
  flake: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/>',
  fog: '<path d="M4 8h16M3 12h18M5 16h14M8 20h8"/>',
  chev: '<path d="M6 9l6 6 6-6"/>'
};
function svg(name, cls, color) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ""}${color ? ` style="color:var(${color})"` : ""} aria-hidden="true">${ICON[name]}</svg>`;
}
/* Pictograme de vreme „în volum”: umplute cu degradeuri, cu umbră și mișcare discretă
   (razele soarelui se rotesc, norii plutesc, picăturile și fulgii cad). Gradientele sunt definite o singură dată
   (WX_DEFS, inserat în pagină la pornire); fără animație dacă telefonul cere „reduce motion”. */
const WX_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
  <radialGradient id="wxSun" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#FFF3B0"/><stop offset=".45" stop-color="#FFC83D"/><stop offset="1" stop-color="#FF8A00"/></radialGradient>
  <radialGradient id="wxGlow"><stop offset=".5" stop-color="#FFC83D" stop-opacity=".45"/><stop offset="1" stop-color="#FFC83D" stop-opacity="0"/></radialGradient>
  <linearGradient id="wxRay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD54A"/><stop offset="1" stop-color="#FF9F0A"/></linearGradient>
  <linearGradient id="wxCloud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#CFD8E3"/></linearGradient>
  <linearGradient id="wxCloudD" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E9EEF4"/><stop offset="1" stop-color="#8E9BAD"/></linearGradient>
  <linearGradient id="wxCloudS" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C5CEDA"/><stop offset="1" stop-color="#5E6B7D"/></linearGradient>
  <linearGradient id="wxDrop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8FD3FF"/><stop offset="1" stop-color="#0A6CFF"/></linearGradient>
  <linearGradient id="wxMoon" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFF8D6"/><stop offset="1" stop-color="#E9BE3A"/></linearGradient>
  <linearGradient id="wxBolt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE45C"/><stop offset="1" stop-color="#FF9F0A"/></linearGradient>
  <linearGradient id="wxFog" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#B7C1CD" stop-opacity=".4"/><stop offset=".5" stop-color="#B7C1CD"/><stop offset="1" stop-color="#B7C1CD" stop-opacity=".4"/></linearGradient>
</defs></svg>`;
const WX_CLOUD = "M20 50h27a11 11 0 0 0 1.2-21.9A15 15 0 0 0 19.4 28.5 10.8 10.8 0 0 0 20 50z";
function wxCloud(fill, dx = 0, dy = 0, k = 1) {
  const tr = `translate(${dx} ${dy}) scale(${k})`;
  return `<g class="wx-cl" transform="${tr}"><path d="${WX_CLOUD}" fill="#1B2A3E" opacity=".14" transform="translate(1.5 3)"/><path d="${WX_CLOUD}" fill="url(#${fill})"/><path d="M22 32.5a9 9 0 0 1 9-4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".7"/></g>`;
}
function wxSun(cx, cy, r) {
  const rays = Array.from({ length: 8 }, (_, i) => `<rect x="${cx - 1.6}" y="${cy - r - 9}" width="3.2" height="6" rx="1.6" fill="url(#wxRay)" transform="rotate(${i * 45} ${cx} ${cy})"/>`).join("");
  return `<circle cx="${cx}" cy="${cy}" r="${r + 9}" fill="url(#wxGlow)"/><g class="wx-rays">${rays}</g><circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#wxSun)"/><circle cx="${cx - r * .35}" cy="${cy - r * .4}" r="${r * .28}" fill="#fff" opacity=".45"/>`;
}
function wxMoon(cx, cy, r) {
  return `<path d="M${cx + r * .35} ${cy - r}a${r} ${r} 0 1 0 ${r * .65} ${r * 1.55}A${r * .78} ${r * .78} 0 0 1 ${cx + r * .35} ${cy - r}z" fill="url(#wxMoon)"/>`;
}
function wxIcon(kind, night) {
  const drops = (n, y = 50) => Array.from({ length: n }, (_, i) => { const x = n === 1 ? 32 : 22 + i * (20 / (n - 1));
    return `<path class="wx-drop" style="animation-delay:${(i * .35).toFixed(2)}s" d="M${x} ${y}c0 0 -4.2 5.8 -4.2 8.4a4.2 4.2 0 0 0 8.4 0c0-2.6-4.2-8.4-4.2-8.4z" fill="url(#wxDrop)"/>`; }).join("");
  const flakes = Array.from({ length: 3 }, (_, i) => `<circle class="wx-flake" style="animation-delay:${(i * .6).toFixed(1)}s" cx="${22 + i * 10}" cy="${52 + (i % 2) * 4}" r="3.8" fill="#fff" stroke="#7F9BC0" stroke-width="1.4"/>`).join("");
  let body;
  switch (kind) {
    case "sun": body = night ? wxMoon(32, 32, 15) : wxSun(32, 32, 13); break;
    case "part": body = (night ? wxMoon(24, 22, 11) : wxSun(24, 22, 9.5)) + wxCloud("wxCloud", 6, 4, .86); break;
    case "cloud": body = wxCloud("wxCloudD", -6, -8, .9) + wxCloud("wxCloud", 2, 0, 1); break;
    case "shower": body = (night ? wxMoon(24, 18, 10) : wxSun(24, 18, 8.5)) + wxCloud("wxCloudD", 4, -6, .86) + drops(2, 44); break;
    case "rain": body = wxCloud("wxCloudS", 0, -8, 1) + drops(3, 44); break;
    case "storm": body = wxCloud("wxCloudS", 0, -8, 1) + `<path class="wx-bolt" d="M33 40l-7 11h6l-3 10 10-13h-6l4-8z" fill="url(#wxBolt)"/>`; break;
    case "snow": body = wxCloud("wxCloudD", 0, -8, 1) + flakes; break;
    case "fog": body = wxCloud("wxCloudD", 0, -10, .95) + `<g class="wx-fog"><rect x="12" y="46" width="40" height="4" rx="2" fill="url(#wxFog)"/><rect x="16" y="54" width="34" height="4" rx="2" fill="url(#wxFog)"/></g>`; break;
    default: body = wxCloud("wxCloud", 0, 0, 1);
  }
  return `<svg class="wx wx-${kind}" viewBox="0 0 64 64" aria-hidden="true">${body}</svg>`;
}
function glyph(c) {
  if (c.snowFrac >= 0.5) return wxIcon("snow");
  if (c.frac >= 0.5) return wxIcon("rain");
  if (c.frac >= 0.25) return wxIcon("shower");
  if (isNum(c.sun) && c.sun >= 6) return wxIcon("sun");
  if (isNum(c.sun) && c.sun >= 2) return wxIcon("part");
  return wxIcon("cloud");
}

/* ---------- date ---------- */
function todayStr() { return new Date(Date.now() + state.offset * 1000).toISOString().slice(0, 10); }
function cap(s) { return s ? s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1) : s; }
function dayLabel(d) {
  const loc = locale(), dt = new Date(d + "T12:00:00Z");
  const fmtD = o => new Intl.DateTimeFormat(loc, Object.assign({ timeZone: "UTC" }, o)).format(dt);
  const wd = cap(fmtD({ weekday: "long" })), wds = cap(fmtD({ weekday: "short" }).replace(/\.$/, ""));
  const dm = fmtD({ day: "numeric", month: "short" });
  const t0 = todayStr(), t1 = addDays(t0, 1);
  let rel = null;
  try { const rf = new Intl.RelativeTimeFormat(loc, { numeric: "auto" }); if (d === t0) rel = cap(rf.format(0, "day")); else if (d === t1) rel = cap(rf.format(1, "day")); } catch (e) {}
  return {
    big: rel || wd,
    small: (rel ? wds + ", " : "") + dm,
    short: rel || `${wds} ${dt.getUTCDate()}`,
    col: [wds, String(dt.getUTCDate())],
    isToday: d === t0
  };
}

/* ---------- încărcare ---------- */
async function fetchJson(url) {
  const r = await fetch(url);
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j || j.error) throw new Error((j && j.reason) || ("HTTP " + r.status));
  return j;
}
function coordQS(loc, pastDays = 0) {
  return `latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}&timezone=auto&forecast_days=14${pastDays ? `&past_days=${pastDays}` : ""}`;
}
const near = (a, b) => a && b && Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02;

// Prognoza păstrată pentru lipsa de semnal: pe șantier internetul cade des, așa că arătăm ultima prognoză
// descărcată (până la STALE_MAX_H ore), cu vârsta ei, în loc de un ecran de eroare.
const STALE_MAX_H = 72;
function fromCache(loc, maxMin = CACHE_MIN) {
  const c = store.get("ms.cache4", null);
  if (!c || !near(c, loc) || Date.now() - c.ts > maxMin * 60000) return false;
  Object.assign(state, { results: c.results, ens: c.ens, soil: c.soil, status: c.status, offset: c.offset, fetchedAt: c.ts });
  state.results.forEach(r => { r.model = MODELS.find(m => m.id === r.id) || r.model; });
  return true;
}
function saveCache() {
  const c = { lat: state.loc.lat, lon: state.loc.lon, ts: state.fetchedAt, offset: state.offset, status: state.status,
    results: state.results.map(r => ({ id: r.model.id, model: r.model, days: r.days })), ens: state.ens, soil: state.soil };
  if (!store.set("ms.cache4", c)) store.del("ms.cache4");
}

async function loadNow(loc) {
  try {
    const j = await fetchJson(`${API}?latitude=${loc.lat.toFixed(4)}&longitude=${loc.lon.toFixed(4)}&current=${CURRENT}&timezone=auto`);
    if (!near(loc, state.loc)) return;
    state.now = j.current || null;
  } catch (e) { state.now = null; }
  renderNow();
}

async function load(force) {
  const loc = state.loc; if (!loc) return;
  $("#noLoc").hidden = true;
  loadNow(loc);
  if (!force && fromCache(loc)) { finishLoad(); return; }
  const id = ++state.reqId;
  state.results = []; state.ens = []; state.soil = []; state.status = {}; state.open = null;
  setStatus("loading", t("loadingModels", { n: MODELS.length }));
  $("#errBox").innerHTML = "";
  $("#days").innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  $("#summary").hidden = true; $("#planner").hidden = true;
  renderModels();
  let done = 0;
  // Mai puține cereri: toate modelele (cu temperatura solului) într-o singură cerere și ansamblurile în alta,
  // în loc de 19 cereri separate. Dacă cererea comună eșuează (de ex. un model indisponibil), revenim la câte una.
  const onModel = (m, j) => {
    if (isNum(j.utc_offset_seconds)) state.offset = j.utc_offset_seconds;
    const days = aggregate(stripKeys(j.hourly || {}, m.id));
    const any = Object.values(days).some(d => d.ok);
    state.status[m.id] = any ? "ok" : "off";
    if (any) state.results.push({ model: m, days });
  };
  const onSoil = (src, j) => {
    const days = aggregateSoil(stripKeys(j.hourly || {}, src.id));
    if (Object.values(days).some(d => isNum(d.s0) || isNum(d.s6))) state.soil.push({ id: src.id, days });
  };
  const onEns = (e, j) => state.ens.push({ id: e, days: aggregateEns(stripKeys(j.hourly || {}, e)) });
  const only = (h, id) => { const o = { time: h.time }; for (const k in h) if (k.endsWith("_" + id)) o[k] = h[k]; return o; };
  const SOIL_VARS = "soil_temperature_0cm,soil_temperature_6cm,soil_temperature_0_to_7cm";
  // 2 zile din urmă: ploaia căzută deja contează pentru săpături și hidroizolații
  const oneByOne = () => {
    const js = MODELS.map(m => fetchJson(`${API}?${coordQS(loc, 2)}&models=${m.id}&hourly=${HOURLY}`)
      .then(j => { if (id === state.reqId) onModel(m, j); })
      .catch(() => { if (id === state.reqId) state.status[m.id] = "off"; })
      .finally(() => {
        if (id !== state.reqId) return;
        done++;
        setStatus("loading", t("gotModels", { done, n: MODELS.length }));
        renderModels();
      }));
    const ss = SOIL_SOURCES.map(src => fetchJson(`${API}?${coordQS(loc)}&models=${src.id}&hourly=${src.vars}`)
      .then(j => { if (id === state.reqId) onSoil(src, j); }).catch(() => {}));
    return Promise.allSettled(js.concat(ss));
  };
  const jobs = [fetchJson(`${API}?${coordQS(loc, 2)}&models=${MODELS.map(m => m.id).join(",")}&hourly=${HOURLY},${SOIL_VARS}`)
    .then(j => {
      if (id !== state.reqId) return;
      // cu mai multe modele, fiecare variabilă vine cu sufixul modelului (temperature_2m_icon_seamless …)
      const H = j.hourly || {};
      MODELS.forEach(m => onModel(m, Object.assign({}, j, { hourly: only(H, m.id) })));
      SOIL_SOURCES.forEach(src => onSoil(src, { hourly: only(H, src.id) }));
      done = MODELS.length; setStatus("loading", t("gotModels", { done, n: MODELS.length })); renderModels();
    })
    .catch(() => id === state.reqId ? oneByOne() : null)];
  // în cererea comună, ansamblurile au alte sufixe decât numele cu care le cerem
  const ENS_SUFFIX = { ecmwf_ifs025: "ecmwf_ifs025_ensemble", gfs025: "ncep_gefs025", icon_seamless: "icon_seamless_eps" };
  const ensJobs = [fetchJson(`${ENS_API}?${coordQS(loc)}&models=${ENS_MODELS.join(",")}&hourly=precipitation`)
    .then(j => {
      if (id !== state.reqId) return;
      const H = j.hourly || {}, suf = e => ENS_SUFFIX[e] || e;
      if (!ENS_MODELS.every(e => ("precipitation_" + suf(e)) in H || ("precipitation_member01_" + suf(e)) in H)) throw new Error("ens keys");
      ENS_MODELS.forEach(e => onEns(e, { hourly: stripKeys(only(H, suf(e)), suf(e)) }));
    })
    .catch(() => Promise.allSettled(ENS_MODELS.map(e => fetchJson(`${ENS_API}?${coordQS(loc)}&models=${e}&hourly=precipitation`)
      .then(j => { if (id === state.reqId) onEns(e, j); }).catch(() => {}))))];
  const soilJobs = [];
  await Promise.allSettled(jobs.concat(ensJobs, soilJobs));
  if (id !== state.reqId) return;
  state.results.sort((a, b) => MODELS.indexOf(a.model) - MODELS.indexOf(b.model));
  if (!state.results.length && fromCache(loc, STALE_MAX_H * 60)) {
    finishLoad();
    setStatus("err", t("offlineStale", { ago: agoText(state.fetchedAt) }));
    $("#errBox").innerHTML = `<div class="err-box">${esc(t("offlineStaleBox"))}<button type="button" id="retry">${esc(t("retry"))}</button></div>`;
    $("#retry").onclick = () => load(true);
    return;
  }
  if (!state.results.length) {
    setStatus("err", t("loadFail"));
    $("#days").innerHTML = "";
    $("#errBox").innerHTML = `<div class="err-box">${esc(t("loadFailBox"))}<button type="button" id="retry">${esc(t("retry"))}</button></div>`;
    $("#retry").onclick = () => load(true);
    return;
  }
  state.fetchedAt = Date.now();
  saveCache();
  finishLoad();
}
// „acum 3 ore”, „ieri” etc., în limba aleasă
function agoText(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  try {
    const rf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
    if (min < 60) return rf.format(-Math.max(min, 1), "minute");
    if (min < 36 * 60) return rf.format(-Math.round(min / 60), "hour");
    return rf.format(-Math.round(min / 1440), "day");
  } catch (e) { return new Date(ts).toLocaleString(); }
}
function finishLoad() {
  renderModels();
  renderUpdated();
  setStatus("ok", t(state.ens.length ? "statusOkEns" : "statusOk", { n: state.results.length }));
  render();
}

/* ---------- desenare ---------- */
function $(s) { return document.querySelector(s); }
function setStatus(kind, text) {
  const el = $("#status"); el.hidden = false; el.className = "status " + kind; $("#statusText").textContent = text;
  document.body.classList.toggle("is-loading", kind === "loading");
}
function renderUpdated() {
  $("#updated").textContent = state.fetchedAt
    ? t("updated", { time: new Date(state.fetchedAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) }) : "";
}
function renderNow() {
  const n = state.now, el = $("#now");
  if (!n || !isNum(n.temperature_2m)) { el.hidden = true; return; }
  el.hidden = false;
  $("#nowT").textContent = fmtT(n.temperature_2m);
  const S = skyScene(), NK = { clear: "sun", cloudy: "part", overcast: "cloud", fog: "fog", drizzle: "shower", rain: "rain", snow: "snow", storm: "storm" };
  $("#nowIcon").innerHTML = wxIcon(NK[S.kind] || "cloud", !S.day);
  const lines = [];
  if (isNum(n.relative_humidity_2m)) lines.push(t("nowHum", { v: fmt(n.relative_humidity_2m) }));
  if (isNum(n.apparent_temperature) && Math.abs(toUser.temp(n.apparent_temperature) - toUser.temp(n.temperature_2m)) >= 2)
    lines.push(t("nowFeels", { t: fmtT(n.apparent_temperature) }));
  $("#nowH").innerHTML = lines.map(esc).join("<br>");
  el.setAttribute("aria-label", `${t("nowTitle")}: ${fmtT(n.temperature_2m)}. ${lines.join(". ")}`);
  updateSky();
}
function allDates() {
  const s = new Set(); state.results.forEach(r => Object.keys(r.days).forEach(d => s.add(d)));
  const t0 = todayStr();
  return [...s].sort().filter(d => d >= t0).slice(0, 14);
}

function render() {
  if (!state.results.length) return;
  if (!$("#status").classList.contains("loading")) document.body.classList.remove("is-loading");
  const cs = allDates().map(consensus);
  const w1 = cs.slice(0, 7), w2 = cs.slice(7, 14);
  const sum1 = summaryHtml(w1), pl1 = plannerHtml(w1), al = alertsHtml(cs);
  $("#alerts").innerHTML = al; $("#alerts").hidden = !al;
  $("#summary").innerHTML = sum1; $("#summary").hidden = !sum1;
  $("#planner").innerHTML = pl1; $("#planner").hidden = !pl1;
  let week2 = "";
  if (w2.length) {
    const ns = w2.map(c => c.n).filter(n => n > 0);
    const a = Math.min(...ns), b = Math.max(...ns);
    const dry = w2.filter(c => c.n && c.frac < 0.25 && c.snowFrac < 0.25).length;
    const sum2 = summaryHtml(w2, true), pl2 = plannerHtml(w2);
    week2 = `<details class="week2" id="week2"${state.week2Open ? " open" : ""}>
      <summary><span class="w2-t">${esc(t("week2Title"))}</span><span class="w2-r">${esc(rangeLabel(w2[0].date, w2[w2.length - 1].date))} · ${esc(t("week2Dry", { n: dry }))}</span></summary>
      <div class="w2-body">
        <p class="w2-note">${esc(t("week2Note", { r: a === b ? a : `${a}–${b}`, n: MODELS.length }))}</p>
        ${sum2 ? `<section class="summary">${sum2}</section>` : ""}
        ${pl2 ? `<section class="planner">${pl2}</section>` : ""}
        <div class="days">${w2.map(dayCard).join("")}</div>
      </div>
    </details>`;
  }
  $("#days").innerHTML = w1.map(dayCard).join("") + week2;
  const wk = $("#week2"); if (wk) wk.addEventListener("toggle", () => { state.week2Open = wk.open; });
  updateRadar();
  document.querySelectorAll(".day-head").forEach(b => b.addEventListener("click", () => toggle(b.closest(".day"))));
  document.querySelectorAll(".planner button.cell, .d-meta button.chip").forEach(b => b.onclick = () => openWorkSheet(b.dataset.date, b.dataset.w));
  if (state.open) { const el = document.querySelector(`.day[data-date="${state.open}"]`); if (el) toggle(el, true); }
}

/* ---------- cerul viu din antet ----------
   Un singur element animat: fundalul antetului arată vremea de acum, din observația curentă (Open-Meteo „current”)
   și, când există, din radar — ploaia cade cu intensitatea și înclinarea date de vânt, ninsoarea plutește,
   ceața trece în benzi, norii se mișcă, cerul senin are soarele (ziua) sau stele (noaptea).
   Se oprește când antetul nu se vede sau aplicația e în fundal; cu „reduce motion” rămâne o imagine fixă. */
const sky = { cv: null, ctx: null, w: 0, h: 0, dpr: 1, parts: [], clouds: [], fog: [], stars: [], scene: null, raf: 0, last: 0, visible: true, flash: 0, nextFlash: 0 };
function skyScene() {
  const n = state.now || {}, R = state.radar;
  const wc = isNum(n.weather_code) ? n.weather_code : null;
  let kind = "clear", inten = 0;
  if (wc != null) {
    if (wc >= 95) { kind = "storm"; inten = 3; }
    else if ((wc >= 71 && wc <= 77) || wc === 85 || wc === 86) { kind = "snow"; inten = wc === 75 || wc === 86 ? 3 : wc === 73 ? 2 : 1; }
    else if ((wc >= 61 && wc <= 67) || (wc >= 80 && wc <= 82)) { kind = "rain"; inten = wc === 65 || wc === 82 ? 3 : wc === 63 || wc === 81 ? 2 : 1; }
    else if (wc >= 51 && wc <= 57) { kind = "drizzle"; inten = 1; }
    else if (wc === 45 || wc === 48) kind = "fog";
    else if (wc === 3) kind = "overcast";
    else if (wc === 2) kind = "cloudy";
  }
  if (isNum(n.precipitation) && n.precipitation > 0 && kind !== "snow" && kind !== "storm") { kind = n.precipitation >= 0.5 ? "rain" : "drizzle"; inten = Math.max(inten, n.precipitation >= 4 ? 3 : n.precipitation >= 1.5 ? 2 : 1); }
  // radarul are întâietate pentru „plouă acum”
  if (R && R.nc && R.nc[0] && R.nc[0].p != null && Date.now() - R.frame < 40 * 60 * 1000) {
    const s0 = R.nc[0];
    if (s0.p >= 0.3 && !["rain", "storm", "snow"].includes(kind)) { kind = "rain"; inten = s0.dbz >= 35 ? 3 : s0.dbz >= RADAR_LIGHT_DBZ ? 2 : 1; }
  }
  const cloud = isNum(n.cloud_cover) ? n.cloud_cover / 100 : kind === "clear" ? 0.1 : 0.8;
  const ws = isNum(n.wind_speed_10m) ? n.wind_speed_10m : 8, wd = isNum(n.wind_direction_10m) ? n.wind_direction_10m : 270;
  const day = n.is_day == null ? true : !!n.is_day;
  return { kind, inten, cloud, wind: -Math.sin(wd * Math.PI / 180) * ws, day };
}
function skySetup() {
  if (sky.cv) return;
  const hd = document.querySelector("header");
  const cv = document.createElement("canvas"); cv.className = "sky"; cv.setAttribute("aria-hidden", "true");
  hd.prepend(cv); sky.cv = cv; sky.ctx = cv.getContext("2d");
  const size = () => { const r = hd.getBoundingClientRect(); sky.dpr = Math.min(2, devicePixelRatio || 1); sky.w = r.width; sky.h = r.height;
    cv.width = Math.round(r.width * sky.dpr); cv.height = Math.round(r.height * sky.dpr); skySeed(); skyFrame(performance.now(), true); };
  new ResizeObserver(size).observe(hd);
  new IntersectionObserver(es => { sky.visible = es[0].isIntersecting; skyLoop(); }).observe(hd);
  document.addEventListener("visibilitychange", skyLoop);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", skyLoop);
  size();
}
function skySeed() {
  const S = sky.scene || skyScene(), W = sky.w, H = sky.h, rnd = (a, b) => a + Math.random() * (b - a);
  const n = { rain: [0, 70, 140, 230], storm: [0, 0, 0, 260], drizzle: [0, 90, 90, 90], snow: [0, 45, 90, 150] }[S.kind]?.[S.inten] || 0;
  sky.parts = Array.from({ length: Math.round(n * Math.max(0.6, W / 420)) }, () => ({ x: rnd(-40, W + 40), y: rnd(-H, H), z: rnd(0.45, 1), s: rnd(0, 6.28) }));
  const nc = Math.round(1 + S.cloud * 4);
  sky.clouds = Array.from({ length: nc }, (_, i) => ({ x: rnd(-0.2, 1.1) * W, y: rnd(0.05, 0.75) * H, r: rnd(0.35, 0.7) * Math.max(W, 320) * 0.5, v: rnd(4, 10) }));
  sky.fog = S.kind === "fog" ? Array.from({ length: 4 }, (_, i) => ({ y: H * (0.35 + i * 0.17), x: rnd(0, W), v: rnd(6, 14) * (i % 2 ? -1 : 1), a: rnd(0.09, 0.16) })) : [];
  sky.stars = !S.day && S.cloud < 0.6 ? Array.from({ length: Math.round(W / 9) }, () => ({ x: rnd(0, W), y: rnd(0, H * 0.8), r: rnd(0.4, 1.2), s: rnd(0, 6.28) })) : [];
}
function updateSky() {
  skySetup();
  const S = skyScene(), old = sky.scene;
  sky.scene = S;
  document.querySelector("header").dataset.sky = S.kind;
  if (!old || old.kind !== S.kind || old.inten !== S.inten || old.day !== S.day || Math.abs(old.cloud - S.cloud) > 0.25) skySeed();
  skyFrame(performance.now(), true); skyLoop();
}
function skyLoop() {
  const run = sky.scene && sky.visible && document.visibilityState === "visible" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (run && !sky.raf) { sky.last = performance.now(); sky.raf = requestAnimationFrame(skyTick); }
  if (!run && sky.raf) { cancelAnimationFrame(sky.raf); sky.raf = 0; }
}
function skyTick(now) {
  sky.raf = requestAnimationFrame(skyTick);
  if (now - sky.last < 1000 / 40) return;          // ~40 de cadre pe secundă ajung, economisim bateria
  skyFrame(now, false);
}
function skyFrame(now, still) {
  const c = sky.ctx, S = sky.scene, W = sky.w, H = sky.h;
  if (!c || !S || !W) return;
  const dt = still ? 0 : Math.min(0.05, (now - sky.last) / 1000); sky.last = now;
  c.setTransform(sky.dpr, 0, 0, sky.dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const wet = ["rain", "storm", "drizzle"].includes(S.kind);
  // cerul: o nuanță discretă peste banda închisă
  const g = c.createLinearGradient(0, 0, 0, H);
  const top = S.kind === "storm" ? "rgba(70,80,110,.55)" : wet ? "rgba(52,78,112,.5)" : S.kind === "snow" ? "rgba(120,140,165,.35)" : S.kind === "fog" ? "rgba(140,148,150,.28)"
    : !S.day ? "rgba(24,34,66,.55)" : S.kind === "clear" ? "rgba(70,62,34,.35)" : "rgba(80,90,96,.3)";
  g.addColorStop(0, top); g.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  // soarele, ziua cu cer mai mult senin: o lumină caldă în spatele temperaturii, care „respiră” încet
  if (S.day && S.cloud < 0.7 && !wet && S.kind !== "snow" && S.kind !== "fog") {
    const b = 0.5 + 0.5 * Math.sin(now / 2600), R = Math.min(W, 420) * (0.42 + b * 0.04);
    const sg = c.createRadialGradient(W * 0.86, H * 0.18, 0, W * 0.86, H * 0.18, R);
    const a = (1 - S.cloud) * 0.34;
    sg.addColorStop(0, `rgba(242,179,0,${a})`); sg.addColorStop(0.45, `rgba(242,179,0,${a * 0.3})`); sg.addColorStop(1, "rgba(242,179,0,0)");
    c.fillStyle = sg; c.fillRect(0, 0, W, H);
  }
  for (const s of sky.stars) { s.s += dt * 1.6; c.fillStyle = `rgba(235,240,255,${0.25 + 0.35 * (0.5 + 0.5 * Math.sin(s.s))})`; c.beginPath(); c.arc(s.x, s.y, s.r, 0, 6.28); c.fill(); }
  // nori: pete moi care alunecă în direcția vântului
  const ca = (wet || S.kind === "overcast" ? 0.10 : 0.07) * (0.4 + S.cloud);
  for (const k of sky.clouds) {
    k.x += dt * k.v * (S.wind >= 0 ? 1 : -1) * (0.4 + Math.min(1.5, Math.abs(S.wind) / 15));
    if (k.x - k.r > W) k.x = -k.r; if (k.x + k.r < 0) k.x = W + k.r;
    const cg = c.createRadialGradient(k.x, k.y, 0, k.x, k.y, k.r);
    cg.addColorStop(0, `rgba(220,226,230,${ca})`); cg.addColorStop(1, "rgba(220,226,230,0)");
    c.fillStyle = cg; c.fillRect(k.x - k.r, k.y - k.r, k.r * 2, k.r * 2);
  }
  for (const f of sky.fog) {
    f.x += dt * f.v; if (f.x > W * 1.3) f.x -= W * 1.6; if (f.x < -W * 0.3) f.x += W * 1.6;
    for (const dx of [0, W * 0.8]) {                       // pete eliptice moi, fără margini drepte
      const cx = f.x - dx, rx = W * 0.55;
      c.save(); c.translate(cx, f.y); c.scale(rx / 30, 1);
      const fg = c.createRadialGradient(0, 0, 0, 0, 0, 30);
      fg.addColorStop(0, `rgba(225,230,230,${f.a})`); fg.addColorStop(1, "rgba(225,230,230,0)");
      c.fillStyle = fg; c.fillRect(-30, -30, 60, 60); c.restore();
    }
  }
  // precipitații
  const slant = Math.max(-0.6, Math.min(0.6, S.wind / 40));
  if (wet) {
    const drz = S.kind === "drizzle", len = drz ? 7 : 13, sp = drz ? 260 : 620;
    c.lineCap = "round";
    for (const p of sky.parts) {
      const v = sp * p.z; p.y += v * dt; p.x += v * slant * dt;
      if (p.y > H + 20) { p.y = -20 - Math.random() * 40; p.x = Math.random() * (W + 80) - 40 - slant * H; }
      c.strokeStyle = `rgba(170,200,240,${(drz ? 0.28 : 0.38) * p.z})`; c.lineWidth = (drz ? 1 : 1.3) * p.z;
      c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - slant * len * p.z, p.y - len * p.z); c.stroke();
    }
  } else if (S.kind === "snow") {
    for (const p of sky.parts) {
      p.s += dt * 1.3; p.y += 34 * p.z * dt; p.x += (Math.sin(p.s) * 14 + slant * 40) * p.z * dt;
      if (p.y > H + 6) { p.y = -6; p.x = Math.random() * W; }
      c.fillStyle = `rgba(240,244,250,${0.5 * p.z})`; c.beginPath(); c.arc(p.x, p.y, 1.1 + 1.4 * p.z, 0, 6.28); c.fill();
    }
  }
  if (S.kind === "storm" && !still) {
    if (!sky.nextFlash) sky.nextFlash = now + 6000 + Math.random() * 12000;
    if (now > sky.nextFlash) { sky.flash = 1; sky.nextFlash = now + 7000 + Math.random() * 14000; }
    if (sky.flash > 0) { c.fillStyle = `rgba(230,235,255,${0.16 * sky.flash})`; c.fillRect(0, 0, W, H); sky.flash = Math.max(0, sky.flash - dt * 4); }
  }
}

/* ---------- radar: ploaia din următoarele 2 ore ----------
   Sursa: compozitul radar european EUMETNET OPERA (date deschise, CC BY 4.0), reflectivitate la 5 minute, grilă de 2 km.
   Fișierele stau pe un server fără CORS, așa că le citim printr-un mic proxy (Cloudflare Worker, vezi worker/).
   Din fiecare cadru citim doar dalele de 512×512 din jurul locului (cereri HTTP Range), estimăm deplasarea ploii
   între ultimele două cadre (potrivire de blocuri; dacă e prea puțină ploaie, vântul de la 700 hPa) și o extrapolăm. */
const RADAR_PROXY = "https://meteo-santier-radar.vitalicmalachi.workers.dev/";
const RADAR_API = "https://api.meteogate.eu/eu-eumetnet-weather-radar/collections/observations/locations/0-20010-0-OPERA";
const RADAR_S3 = "https://s3.waw3-1.cloudferro.com/openradar-24h/";
const RADAR_WET_DBZ = 12;          // calibrat cu stația Chișinău: ploaia slabă de aici apare la 12–18 dBZ (radarele sunt departe, în România)
const RADAR_LIGHT_DBZ = 22;        // sub asta, „ploaie slabă”
const RADAR_STEP = 10, RADAR_LEAD = 120, RADAR_W = 80;   // minute, minute, raza ferestrei în pixeli (160 km)

// Proiecția Lambert azimutală echivalentă (elipsoid WGS84), ca în fișierele OPERA: lat0 55°, lon0 10°, FE 1 950 000, FN −2 100 000
function laea(lat, lon) {
  const a = 6378137, f = 1 / 298.257223563, e2 = 2 * f - f * f, e = Math.sqrt(e2), rad = Math.PI / 180;
  const q = p => { const s = Math.sin(p); return (1 - e2) * (s / (1 - e2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e)); };
  const qp = q(Math.PI / 2), p1 = 55 * rad, p = lat * rad, dl = (lon - 10) * rad;
  const b1 = Math.asin(q(p1) / qp), b = Math.asin(q(p) / qp), Rq = a * Math.sqrt(qp / 2);
  const D = a * Math.cos(p1) / Math.sqrt(1 - e2 * Math.sin(p1) ** 2) / (Rq * Math.cos(b1));
  const B = Rq * Math.sqrt(2 / (1 + Math.sin(b1) * Math.sin(b) + Math.cos(b1) * Math.cos(b) * Math.cos(dl)));
  return [B * D * Math.cos(b) * Math.sin(dl) + 1950000, (B / D) * (Math.cos(b1) * Math.sin(b) - Math.sin(b1) * Math.cos(b) * Math.cos(dl)) - 2100000];
}
const radarUrl = u => RADAR_PROXY + u.slice(RADAR_S3.length);
async function rangeGet(url, a, b) {
  const r = await fetch(url, { headers: { Range: `bytes=${a}-${b}` } });
  if (!r.ok) throw new Error("radar " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}
// Citește antetul TIFF (primii 64 KB): dimensiuni, dale, georeferențiere.
function parseTiffHeader(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint16(0) !== 0x4949 || dv.getUint16(2, true) !== 42) throw new Error("tiff");
  const ifd = dv.getUint32(4, true), n = dv.getUint16(ifd, true), T = {};
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8 };
  for (let i = 0; i < n; i++) {
    const o = ifd + 2 + i * 12, tag = dv.getUint16(o, true), type = dv.getUint16(o + 2, true), cnt = dv.getUint32(o + 4, true);
    const bytes = (size[type] || 1) * cnt, at = bytes <= 4 ? o + 8 : dv.getUint32(o + 8, true);
    if (at + bytes > buf.byteLength) { T[tag] = null; continue; }
    const rd = k => type === 3 ? dv.getUint16(at + k * 2, true) : type === 4 ? dv.getUint32(at + k * 4, true) : type === 12 ? dv.getFloat64(at + k * 8, true) : type === 11 ? dv.getFloat32(at + k * 4, true) : dv.getUint8(at + k);
    T[tag] = type === 2 ? null : Array.from({ length: cnt }, (_, k) => rd(k));
  }
  const H = { w: T[256][0], h: T[257][0], tw: T[322][0], th: T[323][0], off: T[324], cnt: T[325], comp: T[259][0], spp: (T[277] || [1])[0],
    scale: T[33550], tie: T[33922], pred: (T[317] || [1])[0] };
  if (!H.off || !H.cnt || !H.scale || !H.tie || H.comp !== 8 || H.pred !== 1) throw new Error("tiff layout");
  return H;
}
async function inflate(bytes) {
  const ds = new DecompressionStream("deflate");
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
}
// Fereastra (2W+1)² în jurul locului, pe grilă de 2 km (dacă fișierul are 1 km, luăm maximul din fiecare 2×2); NaN = fără acoperire.
async function radarWindow(url, lat, lon, Wpx) {
  const H = parseTiffHeader(await rangeGet(url, 0, 65535));
  const [x, y] = laea(lat, lon);
  const f = Math.max(1, Math.round(2000 / H.scale[0]));
  const c = Math.floor((x - H.tie[3]) / H.scale[0]), r = Math.floor((H.tie[4] - y) / H.scale[1]);
  const W = Wpx || RADAR_W, N = 2 * W + 1, out = new Float32Array(N * N).fill(NaN);
  const r0 = r - W * f, c0 = c - W * f, span = N * f;
  out.N = N; out.x0 = H.tie[3] + c0 * H.scale[0]; out.y0 = H.tie[4] - r0 * H.scale[1]; out.px = H.scale[0] * f;         // colțul și latura ferestrei, în pixeli ai fișierului
  const tilesX = Math.ceil(H.w / H.tw), need = new Set();
  for (let rr = Math.floor(Math.max(0, r0) / H.th); rr <= Math.floor(Math.min(H.h - 1, r0 + span - 1) / H.th); rr++)
    for (let cc = Math.floor(Math.max(0, c0) / H.tw); cc <= Math.floor(Math.min(H.w - 1, c0 + span - 1) / H.tw); cc++) need.add(rr * tilesX + cc);
  await Promise.all([...need].map(async ti => {
    const raw = await inflate(await rangeGet(url, H.off[ti], H.off[ti] + H.cnt[ti] - 1));
    const fl = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    const tr = Math.floor(ti / tilesX) * H.th, tc = (ti % tilesX) * H.tw;
    for (let R = Math.max(tr, r0); R < Math.min(tr + H.th, r0 + span); R++) {
      const i = Math.floor((R - r0) / f);
      for (let C = Math.max(tc, c0); C < Math.min(tc + H.tw, c0 + span); C++) {
        let v = fl[((R - tr) * H.tw + (C - tc)) * H.spp];
        if (v !== v || (v < -1e6 && v > -9e6)) v = -32;              // NaN / −8 888 000 = fără ecou
        else if (v < -9e6) continue;                                   // −9 999 000 = fără acoperire
        const k = i * N + Math.floor((C - c0) / f);
        out[k] = isFinite(out[k]) ? Math.max(out[k], v) : v;
      }
    }
  }));
  return out;
}
// Deplasarea (pixeli / interval) între două cadre, prin potrivire de blocuri pe grila redusă la 4 km.
function radarMotion(a, b, maxShift) {
  const N = 2 * RADAR_W + 1, M = Math.floor(N / 2);
  const ds = g => { const o = new Float32Array(M * M); for (let i = 0; i < M; i++) for (let j = 0; j < M; j++) {
    let s = 0; for (const [di, dj] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { const v = g[(2 * i + di) * N + 2 * j + dj]; s = Math.max(s, isFinite(v) ? Math.max(0, v - 10) : 0); }
    o[i * M + j] = s; } return o; };
  const A = ds(a), B = ds(b);
  let wet = 0; for (let k = 0; k < B.length; k++) if (B[k] >= RADAR_WET_DBZ - 10) wet++;
  if (wet < 40) return null;
  let best = null, bestS = -Infinity, s0 = 0;
  for (let di = -maxShift; di <= maxShift; di++) for (let dj = -maxShift; dj <= maxShift; dj++) {
    let s = 0, n = 0;
    for (let i = maxShift; i < M - maxShift; i++) for (let j = maxShift; j < M - maxShift; j++) { s += B[i * M + j] * A[(i - di) * M + (j - dj)]; n++; }
    s /= n; if (!di && !dj) s0 = s;
    if (s > bestS) { bestS = s; best = [di * 2, dj * 2]; }
  }
  return bestS > 0 ? best : null;
}
async function radarSteering(lat, lon) {
  try {
    const j = await (await fetch(`${API}?latitude=${lat}&longitude=${lon}&hourly=wind_speed_700hPa,wind_direction_700hPa&forecast_hours=2&wind_speed_unit=kmh&timezone=GMT`)).json();
    const v = j.hourly.wind_speed_700hPa[0], d = j.hourly.wind_direction_700hPa[0];
    if (!isNum(v) || !isNum(d)) return [0, 0];
    const gamma = (lon - 10) * Math.sin(55 * Math.PI / 180);          // nordul grilei e rotit față de nordul geografic
    const k = v * 0.8 / 2 / 60, rad = (d - gamma) * Math.PI / 180;    // km/h → pixeli de 2 km pe minut; ploaia merge ceva mai încet decât vântul
    return [Math.cos(rad) * k, -Math.sin(rad) * k];                 // spre unde suflă: rândurile cresc spre sud
  } catch (e) { return [0, 0]; }
}
// Prognoza pe pași de 10 minute: ce fracție din vecinătatea punctului (care crește cu timpul) are ploaie.
function radarNowcast(g, vPerMin) {
  const N = 2 * RADAR_W + 1, ctr = RADAR_W, out = [];
  let cov = 0; for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) if (isFinite(g[(ctr + di) * N + ctr + dj])) cov++;
  if (cov < 13) return null;
  for (let L = 0; L <= RADAR_LEAD; L += RADAR_STEP) {
    const sr = ctr - vPerMin[0] * L, sc = ctr - vPerMin[1] * L, rad = 1 + L / 20;
    let n = 0, wet = 0, mx = -99;
    for (let i = Math.floor(sr - rad); i <= Math.ceil(sr + rad); i++) for (let j = Math.floor(sc - rad); j <= Math.ceil(sc + rad); j++) {
      if (i < 0 || j < 0 || i >= N || j >= N || (i - sr) ** 2 + (j - sc) ** 2 > rad * rad) continue;
      const v = g[i * N + j]; if (!isFinite(v)) continue;
      n++; if (v >= RADAR_WET_DBZ) wet++; mx = Math.max(mx, v);
    }
    out.push({ L, p: n ? wet / n : null, dbz: mx });
  }
  return out;
}
const dbzToMmh = z => Math.pow(Math.pow(10, z / 10) / 200, 1 / 1.6);
async function updateRadar(force) {
  const el = $("#radar"), loc = state.loc;
  if (!el) return;
  if (!RADAR_PROXY || !loc || typeof DecompressionStream === "undefined") { el.hidden = true; return; }
  const key = `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`, R = state.radar;
  if (!force && R && R.key === key && Date.now() - R.at < 8 * 60 * 1000) { renderRadar(); return; }
  if (state.radarBusy) return;
  state.radarBusy = true;
  try {
    const now = new Date(), t0 = new Date(now - 45 * 60 * 1000).toISOString().slice(0, 16) + "Z", t1 = now.toISOString().slice(0, 16) + "Z";
    const txt = await (await fetch(`${RADAR_API}?datetime=${t0}%2F${t1}&f=CoverageJSON&format=GeoTIFF&standard_name=DBZH`)).text();
    const links = [...new Set(txt.match(/https:\/\/s3[^"]+@DBZH\.tiff/g) || [])].filter(u => u.startsWith(RADAR_S3)).sort();
    if (!links.length) throw new Error("no frames");
    const last = links[links.length - 1], prev = links.length >= 3 ? links[links.length - 3] : null;  // ~10 minute între ele
    const tOf = u => { const m = u.match(/@(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)@/); return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]); };
    const [g1, g0] = await Promise.all([radarWindow(radarUrl(last), loc.lat, loc.lon), prev ? radarWindow(radarUrl(prev), loc.lat, loc.lon).catch(() => null) : null]);
    const dtMin = prev ? (tOf(last) - tOf(prev)) / 60000 : 0;
    let v = g0 && dtMin > 0 ? radarMotion(g0, g1, 6) : null, src = "radar";
    if (v) v = [v[0] / dtMin, v[1] / dtMin]; else { v = await radarSteering(loc.lat, loc.lon); src = "wind"; }
    const nc = radarNowcast(g1, v);
    const age = (Date.now() - tOf(last)) / 60000;
    state.radar = { key, at: Date.now(), frame: tOf(last), url: last, nc, src, v, g: g1, lead: Math.max(0, Math.round(age)) };
  } catch (e) {
    state.radar = { key, at: Date.now() - 5 * 60 * 1000, nc: null, err: String(e) };
  } finally { state.radarBusy = false; }
  renderRadar();
}
function renderRadar() {
  const el = $("#radar"), R = state.radar;
  if (sky.scene) updateSky();
  const rn = JSON.stringify(rainNow());
  if (rn !== state.rainNowKey) { state.rainNowKey = rn; if (state.results.length) { render(); return; } }
  if (!el || !R || !R.nc) { if (el) el.hidden = true; return; }
  // pașii sunt relativi la momentul cadrului; îi aducem la „de acum”
  const age = (Date.now() - R.frame) / 60000;
  const steps = R.nc.map(s => ({ ...s, m: Math.round((s.L - age) / 5) * 5 })).filter(s => s.m >= -5 && s.m <= RADAR_LEAD);
  if (!steps.length) { el.hidden = true; return; }
  const wet = s => s.p != null && s.p >= 0.3;
  const nowS = steps[0], raining = wet(nowS), light = nowS.dbz < RADAR_LIGHT_DBZ;
  // ce spun modelele pentru ora curentă — radarul poate rata ploaia slabă de joasă altitudine
  const hNow = (hourly(todayStr()) || []).find(x => x.h === nowHour());
  const n0 = state.now || {}, wc0 = n0.weather_code;
  const nowObsWet = (isNum(n0.precipitation) && n0.precipitation > 0) || (isNum(wc0) && ((wc0 >= 51 && wc0 <= 67) || (wc0 >= 80 && wc0 <= 82) || wc0 >= 95));
  const modelsWet = (hNow && hNow.n && hNow.chance >= 0.5) || nowObsWet;
  let text;
  if (raining) {
    // „se oprește” doar dacă rămâne uscat cel puțin ~30 de minute după aceea (altfel sunt doar pauze între averse)
    const stop = steps.find((s, i) => s.m > 0 && steps.slice(i, i + 3).length === 3 && steps.slice(i, i + 3).every(x => !wet(x)));
    const again = stop && steps.find(s => s.m > stop.m && wet(s));
    text = again ? t(light ? "rdr_lightPause" : "rdr_rainPause", { m: stop.m, r: again.m })
      : stop ? t(light ? "rdr_lightStops" : "rdr_rainStops", { m: stop.m }) : t(light ? "rdr_lightNow" : "rdr_rainNow");
  } else if (nowObsWet) {
    // observația meteo de acum spune că plouă/burnițează, chiar dacă radarul (prea departe) nu vede
    text = t(isNum(wc0) && wc0 >= 51 && wc0 <= 57 ? "rdr_obsDrizzle" : "rdr_obsRain");
  } else if (modelsWet) {
    text = t("rdr_missed");
  } else {
    const start = steps.find(s => wet(s));
    const horizon = Math.floor(steps[steps.length - 1].m / 10) * 10;
    text = start ? (start.m <= 10 ? t("rdr_rainSoon") : t("rdr_rainIn", { m: start.m })) : t("rdr_dry", { m: horizon });
  }
  const tm = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(R.frame + state.offset * 1000));
  const fut = steps.filter(s => s.m >= 0);
  const bars = fut.map(s => `<i style="--p:${s.p == null ? 0 : Math.min(1, s.p)}" class="${wet(s) ? "wet" : ""}" data-m="${s.m}" title="+${s.m} min"></i>`).join("");
  el.hidden = false;
  el.className = "radar" + ((raining || nowObsWet) ? " now" : steps.some(wet) ? " soon" : "");
  el.innerHTML = `<canvas class="rd-map" width="240" height="240" role="img" aria-label="${esc(t("rdr_mapLabel"))}"></canvas>
    <div class="rd-body"><b class="rd-head">${esc(text)}</b>
      <div class="rd-bars" aria-hidden="true">${bars}</div>
      <div class="rd-axis" aria-hidden="true"><span>${esc(t("rdr_now"))}</span><span>+1 h</span><span>+${fut.length ? fut[fut.length - 1].m : 0} min</span></div>
      <small>${esc(t("rdr_src", { t: tm }))}</small></div>`;
  radarAnimStart(el, fut);
  el.onclick = () => openRadarFull();
  el.tabIndex = 0; el.setAttribute("role", "button");
  el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openRadarFull(); } };
}

/* Harta radar mică: ecourile din jurul locului (±80 km), apoi deplasarea lor estimată în următoarele ~2 ore,
   redată ca o buclă scurtă. Bara de timp de alături arată unde e bucla. */
const RADAR_RAMP = [[12, [120, 170, 235, 0.5]], [20, [70, 140, 230, 0.85]], [28, [40, 175, 110, 0.9]], [36, [240, 200, 0, 0.95]], [44, [245, 135, 0, 1]], [52, [225, 50, 40, 1]]];
function radarColor(z) {
  if (!(z >= RADAR_RAMP[0][0])) return null;
  for (let i = RADAR_RAMP.length - 1; i >= 0; i--) if (z >= RADAR_RAMP[i][0]) {
    const a = RADAR_RAMP[i], b = RADAR_RAMP[i + 1]; if (!b) return a[1];
    const f = (z - a[0]) / (b[0] - a[0]); return a[1].map((v, k) => v + (b[1][k] - v) * f);
  }
  return null;
}
const radarAnim = { raf: 0 };
function radarAnimStart(el, fut) {
  cancelAnimationFrame(radarAnim.raf); radarAnim.raf = 0;
  const R = state.radar, cv = el.querySelector(".rd-map");
  if (!R || !R.g || !cv) return;
  const N = 2 * RADAR_W + 1, img = document.createElement("canvas"); img.width = N; img.height = N;
  const ix = img.getContext("2d"), id = ix.createImageData(N, N);
  for (let k = 0; k < N * N; k++) {
    const z = R.g[k], o = k * 4;
    if (!isFinite(z)) { id.data[o] = 120; id.data[o + 1] = 120; id.data[o + 2] = 120; id.data[o + 3] = 40; continue; }
    const c = radarColor(z); if (!c) continue;
    id.data[o] = c[0]; id.data[o + 1] = c[1]; id.data[o + 2] = c[2]; id.data[o + 3] = Math.round(c[3] * 255);
  }
  ix.putImageData(id, 0, 0);
  const cx = cv.getContext("2d"), S = cv.width, sc = S / N, age = (Date.now() - R.frame) / 60000;
  const maxM = fut.length ? fut[fut.length - 1].m : 0, bars = [...el.querySelectorAll(".rd-bars i")];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const PLAY = 6000, HOLD = 1400;
  let t0 = performance.now(), lastBar = -1;
  const draw = now => {
    const ph = reduce ? 0 : ((now - t0) % (PLAY + HOLD)) / PLAY, m = Math.min(1, ph) * maxM, L = m + age;   // minute de la cadru
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, S, S);
    cx.fillStyle = "#121816"; cx.fillRect(0, 0, S, S);
    cx.strokeStyle = "rgba(200,215,210,.16)"; cx.lineWidth = 1;
    for (const km of [25, 50, 75]) { cx.beginPath(); cx.arc(S / 2, S / 2, km / 2 * sc, 0, 6.283); cx.stroke(); }
    cx.beginPath(); cx.moveTo(S / 2, 4); cx.lineTo(S / 2, 14); cx.stroke();
    cx.imageSmoothingEnabled = true;
    cx.drawImage(img, R.v[1] * L * sc, R.v[0] * L * sc, S, S);
    // locul tău
    cx.fillStyle = "#F2B300"; cx.strokeStyle = "#121816"; cx.lineWidth = 2.5;
    cx.beginPath(); cx.arc(S / 2, S / 2, 6, 0, 6.283); cx.fill(); cx.stroke();
    cx.font = "600 22px " + getComputedStyle(document.body).getPropertyValue("--f-mono");
    cx.fillStyle = "rgba(240,244,240,.92)"; cx.textAlign = "right";
    cx.fillText(m < 2.5 ? t("rdr_now") : `+${Math.round(m / 5) * 5} min`, S - 10, S - 12);
    const bi = fut.findIndex(s => s.m >= m - 2.5);
    if (bi !== lastBar) { bars.forEach((b, i) => b.classList.toggle("on", i === bi && !reduce)); lastBar = bi; }
    if (!reduce && el.isConnected && document.visibilityState === "visible") radarAnim.raf = requestAnimationFrame(draw);
    else radarAnim.raf = 0;
  };
  draw(performance.now());
  if (!reduce && !radarAnim.vis) { radarAnim.vis = true; document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !radarAnim.raf && state.radar) renderRadar(); }); }
}


/* ---------- radarul pe tot ecranul ----------
   Hartă de bază OpenFreeMap (OpenStreetMap, fără cheie) prin MapLibre, încărcată doar la prima deschidere.
   Peste ea: ultima imagine radar pe ±300 km și deplasarea estimată a ploii, cu glisor de timp și redare. */
const MAPLIBRE = "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/";
let mlLoad = null;
function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve();
  if (mlLoad) return mlLoad;
  mlLoad = new Promise((ok, bad) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = MAPLIBRE + "maplibre-gl.css"; document.head.appendChild(css);
    const js = document.createElement("script"); js.src = MAPLIBRE + "maplibre-gl.js"; js.onload = ok; js.onerror = () => { mlLoad = null; bad(new Error("maplibre")); };
    document.head.appendChild(js);
  });
  return mlLoad;
}
// inversul proiecției LAEA, prin câțiva pași Newton pe funcția directă
function laeaInv(x, y, lat = 47, lon = 28) {
  for (let i = 0; i < 8; i++) {
    const [fx, fy] = laea(lat, lon), d = 1e-4;
    const [ax, ay] = laea(lat + d, lon), [bx, by] = laea(lat, lon + d);
    const j11 = (ax - fx) / d, j21 = (ay - fy) / d, j12 = (bx - fx) / d, j22 = (by - fy) / d, det = j11 * j22 - j12 * j21;
    const ex = x - fx, ey = y - fy;
    lat += (j22 * ex - j12 * ey) / det; lon += (-j21 * ex + j11 * ey) / det;
    if (Math.abs(ex) + Math.abs(ey) < 1) break;
  }
  return [lon, lat];
}
function radarCanvas(g) {
  const N = g.N, cv = document.createElement("canvas"); cv.width = N; cv.height = N;
  const ix = cv.getContext("2d"), id = ix.createImageData(N, N);
  for (let k = 0; k < N * N; k++) {
    const c = radarColor(g[k]), o = k * 4;
    if (!c) continue;
    id.data[o] = c[0]; id.data[o + 1] = c[1]; id.data[o + 2] = c[2]; id.data[o + 3] = Math.round(c[3] * 235);
  }
  ix.putImageData(id, 0, 0);
  return cv;
}
const rf = { map: null, raf: 0, playing: false, m: 0, t0: 0 };
async function openRadarFull() {
  const R = state.radar, loc = state.loc;
  if (!R || !R.url || !loc) return;
  let el = $("#radarFull");
  if (!el) {
    document.body.insertAdjacentHTML("beforeend", `<div class="rf" id="radarFull" role="dialog" aria-modal="true" aria-labelledby="rfTitle">
      <div class="rf-top"><b id="rfTitle"></b><span id="rfTime" class="rf-time"></span><button type="button" class="rf-x" id="rfClose" aria-label="">×</button></div>
      <div class="rf-map" id="rfMap"></div>
      <div class="rf-msg" id="rfMsg" hidden></div>
      <div class="rf-bottom">
        <button type="button" class="rf-play" id="rfPlay" aria-label=""></button>
        <input type="range" id="rfRange" min="0" max="120" step="5" value="0" aria-label="">
        <div class="rf-legend" aria-hidden="true"><i></i><span id="rfLegLo"></span><span id="rfLegHi"></span></div>
        <small id="rfSrc" class="rf-src"></small>
      </div></div>`);
    el = $("#radarFull");
    $("#rfClose").onclick = closeRadarFull;
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !el.hidden) closeRadarFull(); });
    $("#rfPlay").onclick = () => rfPlay(!rf.playing);
    $("#rfRange").oninput = e => { rfPlay(false); rf.m = +e.target.value; rfShow(); };
  }
  $("#rfTitle").textContent = t("rdr_fullTitle");
  $("#rfClose").setAttribute("aria-label", t("close"));
  $("#rfRange").setAttribute("aria-label", t("rdr_slider"));
  $("#rfLegLo").textContent = t("rdr_legLight"); $("#rfLegHi").textContent = t("rdr_legHeavy");
  const tm = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(R.frame + state.offset * 1000));
  $("#rfSrc").textContent = t("rdr_src", { t: tm }) + " · © OpenFreeMap, OpenMapTiles, OpenStreetMap";
  el.hidden = false; document.body.style.overflow = "hidden";
  const msg = $("#rfMsg"); msg.hidden = false; msg.textContent = t("rdr_loading");
  try {
    await loadMapLibre();
    if (!rf.map) {
      rf.map = new maplibregl.Map({ container: "rfMap", style: "https://tiles.openfreemap.org/styles/positron", center: [loc.lon, loc.lat], zoom: 6.6, attributionControl: false, dragRotate: false, pitchWithRotate: false });
      rf.map.touchZoomRotate.disableRotation();
      await new Promise(r => rf.map.once("load", r));
    } else { rf.map.resize(); rf.map.jumpTo({ center: [loc.lon, loc.lat], zoom: 6.6 }); }
    if (!rf.g || rf.frame !== R.frame || rf.key !== R.key) {
      rf.g = await radarWindow(radarUrl(R.url), loc.lat, loc.lon, 150);
      rf.frame = R.frame; rf.key = R.key; rf.img = radarCanvas(rf.g).toDataURL();
    }
    const coords = rfCoords(0);
    if (rf.map.getSource("radar")) rf.map.getSource("radar").updateImage({ url: rf.img, coordinates: coords });
    else {
      rf.map.addSource("radar", { type: "image", url: rf.img, coordinates: coords });
      rf.map.addLayer({ id: "radar", type: "raster", source: "radar", paint: { "raster-opacity": 0.85, "raster-fade-duration": 0, "raster-resampling": "linear" } });
    }
    if (rf.marker) rf.marker.remove();
    const dot = document.createElement("div"); dot.className = "rf-dot";
    rf.marker = new maplibregl.Marker({ element: dot }).setLngLat([loc.lon, loc.lat]).addTo(rf.map);
    msg.hidden = true;
    const age = (Date.now() - R.frame) / 60000;
    rf.max = Math.max(10, Math.floor((RADAR_LEAD - age) / 5) * 5); $("#rfRange").max = rf.max;
    rf.m = 0; rfShow(); rfPlay(!matchMedia("(prefers-reduced-motion: reduce)").matches);
  } catch (e) {
    msg.hidden = false; msg.textContent = t("rdr_mapErr");
  }
}
function rfCoords(m) {
  const g = rf.g, R = state.radar, age = (Date.now() - R.frame) / 60000, L = m + age;
  const dx = R.v[1] * L * 2000, dy = -R.v[0] * L * 2000, S = g.N * g.px;
  const x0 = g.x0 + dx, y0 = g.y0 + dy;
  return [laeaInv(x0, y0), laeaInv(x0 + S, y0), laeaInv(x0 + S, y0 - S), laeaInv(x0, y0 - S)];
}
function rfShow() {
  if (!rf.map || !rf.map.getSource("radar")) return;
  rf.map.getSource("radar").setCoordinates(rfCoords(rf.m));
  $("#rfRange").value = Math.round(rf.m / 5) * 5;
  const clock = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(Date.now() + rf.m * 60000 + state.offset * 1000));
  $("#rfTime").textContent = rf.m < 2.5 ? `${t("rdr_now")} · ${clock}` : `+${Math.round(rf.m / 5) * 5} min · ${clock}`;
}
function rfPlay(on) {
  rf.playing = on;
  $("#rfPlay").textContent = on ? "❚❚" : "▶";
  $("#rfPlay").setAttribute("aria-label", t(on ? "rdr_pause" : "rdr_play"));
  cancelAnimationFrame(rf.raf); rf.raf = 0;
  if (!on) return;
  let last = performance.now(), hold = 0;
  const step = now => {
    const dt = now - last; last = now;
    if (hold > 0) { hold -= dt; if (hold <= 0) rf.m = 0; }
    else { rf.m += dt / 1000 * (rf.max / 7); if (rf.m >= rf.max) { rf.m = rf.max; hold = 1500; } }
    rfShow();
    if (rf.playing && !$("#radarFull").hidden) rf.raf = requestAnimationFrame(step);
  };
  rf.raf = requestAnimationFrame(step);
}
function closeRadarFull() {
  rfPlay(false);
  const el = $("#radarFull"); if (el) el.hidden = true;
  document.body.style.overflow = "";
}

/* ---------- „nu e locul tău” ----------
   Când e ales alt loc (căutare sau loc salvat) și antetul a ieșit din ecran, o etichetă jos amintește al cui e prognoza. */
function updateAwayPill() {
  let el = $("#awayPill");
  const show = state.chosen && state.headerOut && state.loc;
  if (!show) { if (el) el.hidden = true; return; }
  if (!el) {
    document.body.insertAdjacentHTML("beforeend", `<button type="button" class="away" id="awayPill"></button>`);
    el = $("#awayPill");
    el.onclick = () => { state.chosen = false; updateAwayPill(); window.scrollTo({ top: 0, behavior: "smooth" }); locateMe(false); };
  }
  el.innerHTML = `<span>${esc(t("awayShowing", { p: state.loc.name || t("myLocation") }))}</span><b>${esc(t("awayBack"))}</b>`;
  el.hidden = false;
}

/* ---------- fișa unei lucrări: motivul verdictului + „Verdict greșit?” ----------
   Raportul e anonim: pleacă doar locul (numele localității), data, lucrarea, verdictul afișat și răspunsul omului,
   ca eveniment în statistica GoatCounter (filtrul „report/”), unde administratorul le vede. */
function openDay(date) {
  const day = document.querySelector(`.day[data-date="${date}"]`);
  if (!day) return;
  const w2 = day.closest("details.week2"); if (w2 && !w2.open) w2.open = true;
  toggle(day, true);
  day.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}
function sheetEl() {
  let el = $("#sheet");
  if (el) return el;
  document.body.insertAdjacentHTML("beforeend", `<div class="sheet-bg" id="sheetBg" hidden></div><section class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="shTitle" hidden></section>`);
  $("#sheetBg").onclick = closeSheet;
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
  return $("#sheet");
}
function closeSheet() { const el = $("#sheet"); if (el) { el.hidden = true; $("#sheetBg").hidden = true; } }
const REP_TAGS = ["rain", "dry", "wind", "fog", "frost"];
function repKey(date, w) { return `ms.rep.${date}.${w}`; }
function openWorkSheet(date, w) {
  if (!date || !w) return;
  const c = consensus(date), JJ = c.n ? judgeWorks(c) : {}, j = JJ[w] || { level: "na", reason: t("rt_nodata") };
  const win = c.n ? workWindows(date, JJ)[w] : null;
  const L = dayLabel(date), el = sheetEl();
  const today = date === todayStr();
  let sent = false; try { sent = !!localStorage.getItem(repKey(date, w)); } catch (e) {}
  const report = !today ? "" : sent ? `<p class="sh-done">${esc(t("rep_already"))}</p>` : `
    <div class="sh-rep">
      <h3>${esc(t("rep_title"))}</h3>
      <div class="sh-seg" role="radiogroup">
        <button type="button" role="radio" aria-checked="false" data-ans="could">${esc(t("rep_could"))}</button>
        <button type="button" role="radio" aria-checked="false" data-ans="couldnot">${esc(t("rep_couldnot"))}</button>
      </div>
      <p class="sh-q">${esc(t("rep_what"))}</p>
      <div class="sh-tags">${REP_TAGS.map(k => `<button type="button" aria-pressed="false" data-tag="${k}">${esc(t("rep_t_" + k))}</button>`).join("")}</div>
      <button type="button" class="btn primary sh-send" disabled>${esc(t("rep_send"))}</button>
      <p class="sh-note">${esc(t("rep_anon"))}</p>
    </div>`;
  el.innerHTML = `
    <div class="sh-head">
      <span class="cell ${j.level}" aria-hidden="true">${LEVEL_SYM[j.level]}</span>
      <div><b id="shTitle">${esc(t("w_" + w))}</b> · ${esc(lvl(j.level))}<br><small>${esc(L.big)}${L.small ? ", " + esc(L.small) : ""}</small></div>
      <button type="button" class="sh-x" aria-label="${esc(t("close"))}">×</button>
    </div>
    <p class="sh-reason">${esc(j.reason || "—")}</p>
    ${win ? `<p class="sh-win${win.none ? " none" : ""}">${svg("sunS")}${esc(winText(win))}</p>` : ""}
    <button type="button" class="btn sh-day">${esc(t("rep_openDay"))}</button>
    ${report}`;
  el.hidden = false; $("#sheetBg").hidden = false;
  el.querySelector(".sh-x").onclick = closeSheet;
  el.querySelector(".sh-day").onclick = () => { closeSheet(); openDay(date); };
  const send = el.querySelector(".sh-send");
  if (send) {
    let ans = null; const tags = new Set();
    el.querySelectorAll("[data-ans]").forEach(b => b.onclick = () => {
      ans = b.dataset.ans;
      el.querySelectorAll("[data-ans]").forEach(x => x.setAttribute("aria-checked", String(x === b)));
      send.disabled = false;
    });
    el.querySelectorAll("[data-tag]").forEach(b => b.onclick = () => {
      const k = b.dataset.tag; tags.has(k) ? tags.delete(k) : tags.add(k);
      b.setAttribute("aria-pressed", String(tags.has(k)));
    });
    send.onclick = () => {
      if (!ans) return;
      const loc = state.loc || {}, place = (loc.name || "?").replace(/[\/?#]/g, " ").trim();
      const wx = `rain ${c.wet}/${c.n}${isNum(c.precipWet) ? " " + c.precipWet.toFixed(1) + "mm" : ""}, gust ${isNum(c.gust) ? Math.round(c.gust) : "?"}km/h${c.fog ? ", fog " + c.fog.label : ""}`;
      const path = `report/${loc.cc || "XX"}/${place}/${date}/${w}/${j.level}-${ans}`;
      const title = `${place} (${loc.cc || "?"}) ${date} at ${String(nowHour()).padStart(2, "0")}:00 · ${w}: app said ${j.level} (${j.reason}) · user: ${ans}` +
        `${tags.size ? " · saw: " + [...tags].join(",") : ""} · ${wx} · thr ${state.thr}mm · v${APP_VERSION} · ${PLATFORM}`;
      track(path, title, true);
      try { localStorage.setItem(repKey(date, w), "1"); } catch (e) {}
      el.querySelector(".sh-rep").outerHTML = `<p class="sh-done">${esc(t("rep_thanks"))}</p>`;
    };
  }
  el.querySelector(".sh-x").focus();
}

function rangeLabel(d1, d2) {
  const f = d => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(d + "T12:00:00Z"));
  return `${f(d1)} – ${f(d2)}`;
}

function dayCard(c) {
  const L = dayLabel(c.date);
  const votes = c.kinds.map(k => `<i class="${k}"></i>`).join("");
  const amt = c.wet ? (c.snowFrac >= 0.5 && isNum(c.snow) ? ` · ~${fmtS(c.snow)}` : isNum(c.precipWet) ? ` · ~${fmtP(c.precipWet)}` : "") : "";
  const chips = [];
  if (isNum(c.dayGust)) chips.push(`<span class="chip" title="${esc(t("chipWindTitle"))}">${svg("wind")}<span class="num">${fmtW(c.dayGust)}</span><span style="color:var(--muted)">${dirLabel(c.dir)}</span></span>`);
  if (isNum(c.sun)) chips.push(`<span class="chip">${svg("sunS")}${esc(t("chipSun", { h: fmt(c.sun, c.sun < 1 && c.sun > 0 ? 1 : 0) }))}</span>`);
  if (c.fog) chips.push(`<span class="chip fogc" title="${esc(t("fogTitle"))}">${svg("fog")}${esc(t("chipFog", { h: c.fog.label }))}</span>`);
  if (c.snowy) chips.push(`<span class="chip" style="color:var(--snow)">${svg("flake")}${esc(t("chipSnow", { a: c.snowy, b: c.n }))}</span>`);
  if (c.isToday && isNum(c.earlier) && c.earlier >= state.thr) chips.push(`<span class="chip" style="color:var(--rain)" title="${esc(t("earlierTitle"))}">${svg("drops")}${esc(t("earlierToday", { v: fmtP(c.earlier) }))}</span>`);
  if (c.ensProb != null) chips.push(`<span class="chip" title="${esc(t("chipEnsTitle", { n: c.ensN }))}">${svg("drops")}${esc(t("chipEns", { p: Math.round(c.ensProb * 100) }))}</span>`);
  if (isNum(c.soil0) && c.soil0 <= 2) {
    const frozen = c.soil0 < 0;
    chips.push(`<span class="chip" style="color:var(${frozen ? "--snow" : "--muted"})" title="${esc(t("chipSoilTitle"))}">${svg("flake")}${esc(t(frozen ? "chipSoilFrost" : "chipSoil", { t: fmtT(c.soil0) }))}</span>`);
  }
  const J = judgeWorks(c), WN = workWindows(c.date, J);
  activeWorks().forEach(w => {
    const j = J[w], win = WN[w]; if (!j || j.level === "na") return;
    const hrs = win && !win.none && !win.full ? ` <span class="win num">${hh(win.a)}–${hh(win.b)}</span>` : "";
    chips.push(`<button type="button" class="chip flag ${j.level}" data-date="${c.date}" data-w="${w}" title="${esc(t("w_" + w))}: ${esc(j.reason)}${win ? " · " + esc(winText(win)) : ""}">${esc(t("ws_" + w))}${hrs}</button>`);
  });
  return `<article class="day${L.isToday ? " today" : ""}" data-date="${c.date}" data-open="false">
    <button class="day-head" type="button" aria-expanded="false" aria-controls="det-${c.date}">
      <div class="d-date"><b>${esc(L.big)}</b><span>${esc(L.small)}</span></div>
      <div class="d-glyph">${glyph(c)}</div>
      <div class="d-temp"><span class="tmax">${fmtT(c.tmax)}</span><span class="tmin">${fmtT(c.tmin)}</span></div>
      <div class="d-rain"><div class="votes" aria-hidden="true">${votes}</div>
        <div class="votes-lbl"><b>${esc(rainText(c))}</b><br><span class="num">${esc(t("modelsCount", { wet: c.wet, n: c.n }))}</span>${c.isToday && c.fromHour > 0 ? ` · ${esc(t("fromHour", { h: String(c.fromHour).padStart(2, "0") + ":00" }))}` : ""}${esc(amt)}</div></div>
      ${svg("chev", "chev")}
    </button>
    <div class="d-meta">${chips.join("")}</div>
    <div class="d-detail" id="det-${c.date}" hidden></div>
  </article>`;
}

/* ---------- alerte: ce trebuie știut în următoarele 3 zile ---------- */
// Doar evenimentele care schimbă planul pe șantier, pentru lucrările urmărite. Pragurile sunt cele din Setări.
function alertsHtml(cs) {
  const L = state.limits, act = new Set(activeWorks()), items = [];
  const day = c => dayLabel(c.date).big;
  cs.slice(0, 3).forEach((c, i) => {
    if (!c.n) return;
    const next = cs[i + 1];
    const tmin = c.isToday ? c.wtmin : c.tmin;   // azi: doar orele care au rămas
    if (isNum(tmin) && tmin < 0 && ["beton", "zidarie", "vopsire", "fatada", "hidro"].some(w => act.has(w)))
      items.push(["stop", t("al_frost", { d: day(c), t: fmtT(tmin) })]);
    else if (next && next.n && isNum(next.tmin) && next.tmin < 0 && (act.has("beton") || act.has("zidarie")))
      items.push(["warn", t("al_pourFrost", { d: day(c), t: fmtT(next.tmin) })]);
    const gs = isNum(c.gustSafe) ? c.gustSafe : c.gust;
    if (isNum(gs) && act.has("macara") && gs >= L.macara.gustStop) items.push(["stop", t("al_crane", { d: day(c), v: fmtW(gs) })]);
    else if (isNum(gs) && (act.has("acoperis") || act.has("tamplarie") || act.has("macara")) && gs >= L.acoperis.gustWarn) items.push(["warn", t("al_wind", { d: day(c), v: fmtW(gs) })]);
    if (c.snowFrac >= 0.5) items.push(["warn", t("al_snow", { d: day(c) })]);
    else if (c.frac >= 0.5 && isNum(c.precipWet) && c.precipWet >= 10) items.push(["warn", t("al_rain", { d: day(c), v: fmtP(c.precipWet) })]);
  });
  if (!items.length) return "";
  return `<h2>${esc(t("al_title"))}</h2><ul>${items.map(([l, txt]) => `<li class="${l}"><span class="cell ${l}" aria-hidden="true">${LEVEL_SYM[l]}</span>${esc(txt)}</li>`).join("")}</ul>`;
}
function summaryHtml(cs, noTitle) {
  const good = [], rain = [], unsure = [], snow = [], wind = [], frost = [], soilFrost = [], fog = [];
  const strong = Math.min(state.limits.macara.gustStop, state.limits.acoperis.gustStop);
  cs.forEach(c => {
    if (!c.n) return;
    const s = dayLabel(c.date).short;
    if (c.snowFrac >= 0.5) snow.push(s);
    else if (c.frac >= 0.5) rain.push(s);
    else if (c.frac >= 0.25) unsure.push(s);
    if (isNum(c.gust) && c.gust >= strong) wind.push(s);
    if (isNum(c.tmin) && c.tmin < 0) frost.push(s);
    if (isNum(c.soil0) && c.soil0 < 0) soilFrost.push(s);
    if (c.fog) fog.push(`${s} ${c.fog.label}`);
    if (c.frac < 0.25 && c.snowFrac < 0.25 && !(isNum(c.gust) && c.gust >= strong)) good.push(s);
  });
  const row = (key, color, arr) => arr.length ? `<div class="sum-row"><div class="k"><i style="background:var(${color})"></i>${esc(t(key))}</div><div class="v">${arr.map(x => `<span class="tag">${esc(x)}</span>`).join("")}</div></div>` : "";
  const html = row("sumDry", "--ok", good) + row("sumRain", "--rain", rain) + row("sumUnsure", "--warn", unsure)
    + row("sumSnow", "--snow", snow) + row("sumWind", "--stop", wind) + row("sumFrostAir", "--snow", frost) + row("sumFrostSoil", "--snow", soilFrost) + row("sumFog", "--muted", fog);
  return html ? `${noTitle ? "" : `<h2>${esc(t("summaryTitle"))}</h2>`}<div>${html}</div>` : "";
}

function plannerHtml(cs) {
  const ws = activeWorks();
  if (!ws.length || !cs.length) return "";
  const Ls = cs.map(c => dayLabel(c.date));
  const head = Ls.map(L => `<th scope="col"${L.isToday ? ' class="today"' : ""}>${esc(L.col[0])}<br>${esc(L.col[1])}</th>`).join("");
  const J = cs.map(judgeWorks);
  const body = ws.map(w => `<tr><th scope="row">${esc(t("ws_" + w))}</th>${cs.map((c, i) => {
    const j = (c.n ? J[i][w] : null) || { level: "na", reason: t("rt_nodata") };
    return `<td><button type="button" class="cell ${j.level}" data-date="${c.date}" data-w="${w}" aria-label="${esc(t("w_" + w))}, ${esc(Ls[i].big)}: ${esc(lvl(j.level))}. ${esc(j.reason)}" title="${esc(j.reason)}">${LEVEL_SYM[j.level]}</button></td>`;
  }).join("")}</tr>`).join("");
  return `<details class="pl-box"><summary><h2>${esc(t("plannerTitle"))}</h2><span class="chev2" aria-hidden="true"></span></summary>
    <div class="pl-wrap"><table class="pl"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="pl-legend"><span><b class="cell ok">✓</b>${esc(lvl("ok"))}</span><span><b class="cell warn">!</b>${esc(lvl("warn"))}</span><span><b class="cell stop">✕</b>${esc(lvl("stop"))}</span><span>${esc(t("legendTap"))}</span></div></details>`;
}

function drawCurve(root) {
  const grid = root.querySelector(".hgrid"), svgEl = grid && grid.querySelector("svg.curve");
  if (!svgEl) return;
  const g = grid.getBoundingClientRect();
  const pts = [];
  grid.querySelectorAll(".hc").forEach(c => {
    const p = parseFloat(c.dataset.p), bar = c.querySelector(".bar");
    if (!isFinite(p) || !bar) return;
    const r = bar.getBoundingClientRect();
    pts.push([r.left - g.left + r.width / 2, r.bottom - g.top - p * r.height]);
  });
  svgEl.setAttribute("width", Math.ceil(g.width)); svgEl.setAttribute("height", Math.ceil(g.height));
  svgEl.setAttribute("viewBox", `0 0 ${Math.ceil(g.width)} ${Math.ceil(g.height)}`);
  if (pts.length < 2) { svgEl.innerHTML = ""; return; }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    const lo = Math.max(p1[1], p2[1]), hi = Math.min(p1[1], p2[1]);   // fără depășiri în afara celor două puncte
    c1[1] = Math.min(lo, Math.max(hi, c1[1])); c2[1] = Math.min(lo, Math.max(hi, c2[1]));
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  svgEl.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function toggle(el, forceOpen) {
  const det = el.querySelector(".d-detail");
  const open = forceOpen || el.dataset.open !== "true";
  document.querySelectorAll('.day[data-open="true"]').forEach(o => {
    if (o !== el) { o.dataset.open = "false"; o.querySelector(".d-detail").hidden = true; o.querySelector(".day-head").setAttribute("aria-expanded", "false"); }
  });
  el.dataset.open = String(open); det.hidden = !open;
  el.querySelector(".day-head").setAttribute("aria-expanded", String(open));
  state.open = open ? el.dataset.date : null;
  if (open) {
    det.innerHTML = detailHtml(el.dataset.date);
    const hs = det.querySelector(".hours");
    const first = hs && (hs.querySelector(".hc.now") || hs.querySelectorAll(".hc")[6]);
    if (first) hs.scrollLeft = Math.max(0, first.offsetLeft - hs.offsetLeft - 8);
    drawCurve(det);
  }
}

function detailHtml(date) {
  const c = consensus(date);
  const soil = (isNum(c.soil0) || isNum(c.soil6))
    ? `<div class="soil-line">${svg("flake")}<span>${esc(t("soilLine", { a: fmtT(c.soil0), b: fmtT(c.soil6) }))}${isNum(c.soil0) && c.soil0 < 0 ? esc(t("soilFrost")) : ""}</span></div>` : "";
  const isToday = date === todayStr();
  const nowH = new Date(Date.now() + state.offset * 1000).getUTCHours();
  const fogH = fogByHour(date);
  const hrs = hourly(date).map(b => {
    const fz = fogH[b.h] && fogH[b.h].n && fogH[b.h].frac >= FOG_FRAC;
    const hh = String(b.h).padStart(2, "0");
    const cls = `hc${isToday && nowH === b.h ? " now" : ""}${isToday && b.h < nowH ? " past" : ""}${b.n ? "" : " na"}`;
    if (!b.n) return `<div class="${cls}" data-p=""><span class="h">${hh}</span><span class="bar"></span><span class="t">–</span><span class="g">–</span></div>`;
    return `<div class="${cls}" data-p="${b.chance.toFixed(3)}" title="${hh}:00–${String((b.h + 1) % 24).padStart(2, "0")}:00 · ${esc(t("hourTip", { wet: b.wet, drz: b.drz, n: b.n }))}"><span class="h">${hh}</span>
      <span class="bar"><span class="dz" style="height:${Math.round((b.frac + b.dfrac) * 100)}%"></span><span class="${b.snow * 2 >= b.wet && b.snow ? "s" : ""}" style="height:${Math.round(b.frac * 100)}%"></span></span>
      <span class="t">${fmtT(b.t)}</span><span class="g">${isNum(b.g) ? fmt(toUser.wind(b.g)) : "–"}</span><span class="fz${fz ? " on" : ""}" title="${fz ? esc(t("fogTip", { f: fogH[b.h].f, n: fogH[b.h].n })) : ""}">${fz ? "≋" : ""}</span></div>`;
  }).join("");
  const thr = state.thr;
  const rows = state.results.map(r => {
    const d = r.days[date]; if (!d) return "";
    const wet = d.ok && d.precip >= thr;
    return `<tr><td>${esc(r.model.name)} <small>${esc(r.model.org)}</small></td>
      <td>${fmtT(d.tmin)} / ${fmtT(d.tmax)}</td>
      <td class="${wet ? "wet" : ""}">${d.ok ? fmtPn(d.precip) : "–"}</td>
      <td>${d.ok && isNum(d.snow) ? fmt(toUser.snow(d.snow), 1) : "–"}</td>
      <td>${isNum(d.gust) ? fmt(toUser.wind(d.gust)) : "–"}</td>
      <td>${isNum(d.sun) ? fmt(d.sun, 1) : "–"}</td></tr>`;
  }).join("");
  return `${soil}
    <div class="section-h">${esc(t("hourlyTitle"))}</div>
    <div class="hours"><div class="hgrid">${hrs}<svg class="curve" aria-hidden="true"></svg></div></div>
    <div class="legend">${esc(t("hourlyLegend", { u: unitLabel.wind() }))} ${esc(t("drizzleLegend", { a: fmtPn(DRIZZLE), b: fmtPn(WET_HOUR), u: unitLabel.precip() }))} ${esc(t("fogLegend"))} ${esc(t("curveLegend"))}</div>
    <details class="models-box"><summary class="section-h">${esc(t("modelsTitle"))}<span class="chev" aria-hidden="true"></span></summary>
    <div class="tbl-wrap"><table>
      <thead><tr><th>${esc(t("th_model"))}</th><th>${esc(t("th_minmax"))}</th><th>${esc(t("th_rain", { u: unitLabel.precip() }))}</th><th>${esc(t("th_snow", { u: unitLabel.snow() }))}</th><th>${esc(t("th_gust", { u: unitLabel.wind() }))}</th><th>${esc(t("th_sun"))}</th></tr></thead>
      <tbody>${rows}</tbody></table></div></details>`;
}

function renderModels() {
  $("#modelList").innerHTML = MODELS.map(m => {
    const s = state.status[m.id];
    return `<span class="${s === "off" ? "off" : ""}" title="${esc(m.org)}">${esc(m.name)}</span>`;
  }).join("");
}

/* ---------- textele fixe și setările ---------- */
function applyStatic() {
  document.documentElement.lang = state.lang;
  document.title = t("brand");
  const at = document.querySelector('meta[name="apple-mobile-web-app-title"]'); if (at) at.content = t("brand");
  const mf = document.querySelector('link[rel="manifest"]'); if (mf) mf.href = `manifest-${state.lang}.json`;
  const md = document.querySelector('meta[name="description"]'); if (md) md.content = t("tagline");
  document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
  $("#q").placeholder = t("searchPh");
  $("#days").setAttribute("aria-label", t("tagline"));
  if (state.loc) $("#placeName").textContent = state.loc.name || t("myLocation");
}

/* ---------- precizia verificată (accuracy.json, actualizat săptămânal de GitHub Actions) ---------- */
const SITE = "https://vitalicmalachi-ops.github.io/meteo-santier/";
// Precizia arătată utilizatorului: prognoza cu 1–7 zile înainte față de stațiile meteo (leadtime.json, din
// tools/verify_leadtime.py, cu aceleași reguli ca aplicația). Înlocuiește vechiul procent din accuracy.json, care
// verifica doar primele ore ale fiecărei rulări și ieșea mare și pentru că majoritatea perioadelor sunt fără ploaie.
async function loadAccuracy() {
  try {
    const r = await fetch(`${NATIVE ? SITE : ""}leadtime.json?t=${Math.floor(Date.now() / 36e5)}`, { cache: "no-cache" });
    if (!r.ok) return;
    state.acc = await r.json(); renderAccuracy();
  } catch (e) {}
}
function renderAccuracy() {
  const el = $("#accuracy"), a = state.acc;
  if (!el) return;
  const leads = a && a.leads ? ["day1", "day2", "day3", "day5", "day7"].filter(k => a.leads[k] && a.leads[k].rain) : [];
  if (!leads.length) { el.hidden = true; return; }
  const upd = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(new Date(a.updated));
  const pct = v => isNum(v) ? Math.round(v * 100) + "%" : "–";
  const dT = v => isNum(v) ? "±" + fmt(state.units.temp === "F" ? v * 9 / 5 : v, 1) + "°" : "–";
  const rows = leads.map(k => {
    const L = a.leads[k], tm = L.tmin && L.tmin[L.tmin.app || "p25"];
    return `<tr><td class="num">${k.slice(3)}</td><td class="num">${pct(L.rain.pod)}</td><td class="num">${pct(L.rain.far)}</td><td class="num">${tm ? dT(tm.mae) : "–"}</td></tr>`;
  }).join("");
  el.hidden = false;
  el.innerHTML = `<details class="set-box acc-box"><summary>${esc(t("acc_title"))} · <span class="num">${esc(t("accL_sum", { p: Math.round(a.leads.day1.rain.pod * 100) }))}</span></summary>
    <p>${esc(t("accL_line", { s: (a.stations || []).length, d: a.days }))}</p>
    <div class="tbl-wrap"><table class="acc-tbl"><thead><tr><th>${esc(t("accL_ahead"))}</th><th>${esc(t("accL_rain"))}</th><th>${esc(t("accL_fa"))}</th><th>${esc(t("accL_tmin"))}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="acc-note">${esc(t("accL_note", { thr: fmtP(a.rule.rain_thr_mm_12h), u: upd }))}</p></details>`;
}

function renderSettings() {
  renderAccuracy();
  const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const thrOpts = [[0.5, "thrAny"], [1, "thrReal"], [1.5, ""], [2, ""], [3, "thrHeavy"]].map(([v, k]) => [v, k ? `${fmtP(v)} · ${t(k)}` : fmtP(v)]);
  const limits = WORK_IDS.map(w => `<fieldset><legend>${esc(t("w_" + w))}</legend>${LIMITS[w].map(x => {
    const v = toUser[x.u](state.limits[w][x.k]);
    const dec = x.u === "precip" && state.units.precip === "in" ? 1 : 0;
    const step = dec ? "0.1" : "1";
    return `<label for="lim-${w}-${x.k}"><span>${esc(t(limitLabelKey(w, x.k)))}</span><span class="lim-in"><input type="number" inputmode="decimal" step="${step}" id="lim-${w}-${x.k}" data-w="${w}" data-k="${x.k}" data-u="${x.u}" value="${Number(v.toFixed(dec))}"><i>${esc(unitLabel[x.u]())}</i></span></label>`;
  }).join("")}</fieldset>`).join("");
  $("#settings").innerHTML = `
    <details class="set-box" id="setBox"${state.setOpen ? " open" : ""}>
    <summary>${esc(t("settingsTitle"))}</summary>
    <div class="set-grid">
      <label>${esc(t("setLang"))}${sel("setLang", [["auto", `${t("langAuto")} · ${(LANGS.find(x => x[0] === detectLang()) || LANGS[0])[1]}`]].concat(LANGS), state.langChoice || "auto")}</label>
      <label>${esc(t("setTemp"))}${sel("setTemp", [["C", "°C"], ["F", "°F"]], state.units.temp)}</label>
      <label>${esc(t("setWind"))}${sel("setWind", [["kmh", "km/h"], ["ms", "m/s"], ["mph", "mph"]], state.units.wind)}</label>
      <label>${esc(t("setPrecip"))}${sel("setPrecip", [["mm", "mm · cm"], ["in", "in"]], state.units.precip)}</label>
      <label>${esc(t("setTheme"))}${sel("setTheme", [["auto", t("th_auto")], ["light", t("th_light")], ["dark", t("th_dark")], ["contrast", t("th_contrast")]], store.get("ms.theme", "auto"))}</label>
      <label class="wide">${esc(t("setRainThr"))}${sel("thr", thrOpts, state.thr)}</label>
    </div>
    <h2 class="section-h">${esc(t("worksFollowed"))}</h2>
    <div class="work-pick">${WORK_IDS.map(w => `<label><input type="checkbox" id="wk-${w}" value="${w}"${state.works.includes(w) ? " checked" : ""}>${esc(t("w_" + w))}</label>`).join("")}</div>
    <div class="set-grid hours-row">
      <label>${esc(t("workFrom"))}${sel("hFrom", Array.from({ length: 24 }, (_, h) => [h, hh(h) + ":00"]), state.hours.from)}</label>
      <label>${esc(t("workTo"))}${sel("hTo", Array.from({ length: 24 }, (_, h) => [h + 1, hh(h + 1) + ":00"]), state.hours.to)}</label>
      <p class="wide set-note">${esc(t("setWorkHours"))}: ${esc(t("workWinNote"))}</p>
    </div>
    <details class="limits" id="limitsBox"${state.limitsOpen ? " open" : ""}>
      <summary>${esc(t("limitsTitle"))}</summary>
      <p>${esc(t("limitsNote"))}</p>
      <div class="lim-grid">${limits}</div>
      <button type="button" class="reset" id="resetLimits">${esc(t("resetLimits"))}</button>
    </details>
    </details>
    <h2 class="section-h">${esc(t("modelsUsed"))}</h2>
    <div class="models" id="modelList"></div>
    <p>${esc(t("helpVotes"))} ${esc(t("helpCautious"))}</p>
    <p>${esc(t("disclaimer"))}</p>
    <p class="privacy-link"><a href="privacy.html?lang=${state.lang}">${esc(t("privacyLink"))}</a></p>
    <p>${t("credit", { link: '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a>' })}</p>`;
  renderModels();
  const rerender = () => { renderSettings(); renderNow(); if (state.results.length) render(); };
  $("#setLang").onchange = e => {
    const v = e.target.value;
    state.langChoice = v === "auto" ? null : v;
    if (state.langChoice) store.set("ms.lang", state.langChoice); else store.del("ms.lang");
    state.lang = state.langChoice || detectLang();
    track(`lang-set/${v}`, `Language chosen: ${v}`, true); applyStatic(); renderUpdated(); if (state.results.length) finishLoad(); rerender(); };
  $("#setTemp").onchange = e => { state.userUnits.temp = e.target.value; store.set("ms.units", state.userUnits); applyUnits(); rerender(); };
  $("#setWind").onchange = e => { state.userUnits.wind = e.target.value; store.set("ms.units", state.userUnits); applyUnits(); rerender(); };
  $("#setPrecip").onchange = e => { state.userUnits.precip = e.target.value; store.set("ms.units", state.userUnits); applyUnits(); rerender(); };
  $("#setTheme").onchange = e => {
    const v = e.target.value; store.set("ms.theme", v);
    if (v === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
    const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = v === "contrast" ? "#000000" : "#1D2120";
  };
  $("#thr").onchange = e => { state.thr = Number(e.target.value); store.set("ms.thr", state.thr); if (state.results.length) render(); };
  WORK_IDS.forEach(w => { $(`#wk-${w}`).onchange = () => {
    state.works = WORK_IDS.filter(id => $(`#wk-${id}`).checked);
    store.set("ms.works", state.works);
    if (state.results.length) render();
  }; });
  const setHours = () => {
    const a = Number($("#hFrom").value), b = Number($("#hTo").value);
    state.hours = b > a ? { from: a, to: b } : { from: a, to: Math.min(24, a + 1) };
    store.set("ms.hours", state.hours);
    if (state.results.length) render();
    renderSettings();
  };
  $("#hFrom").onchange = setHours; $("#hTo").onchange = setHours;
  $("#limitsBox").addEventListener("toggle", e => { state.limitsOpen = e.target.open; });
  $("#setBox").addEventListener("toggle", e => { state.setOpen = e.target.open; });
  document.querySelectorAll(".lim-grid input").forEach(i => i.onchange = () => {
    const v = parseFloat(String(i.value).replace(",", "."));
    if (!isFinite(v)) { renderSettings(); return; }
    state.limits[i.dataset.w][i.dataset.k] = fromUser[i.dataset.u](v);
    store.set("ms.limits", state.limits);
    if (state.results.length) render();
  });
  $("#resetLimits").onclick = () => { state.limits = defaultLimits(); store.del("ms.limits"); rerender(); toast(t("toastReset")); };
}

/* ---------- locație ---------- */
function setLoc(loc, opts = {}) {
  state.loc = { lat: +loc.lat, lon: +loc.lon, name: loc.name || null, cc: loc.cc || null };
  setCountry(state.loc.cc, true);
  $("#placeName").textContent = state.loc.name || t("myLocation");
  $("#placeCoords").textContent = `${state.loc.lat.toFixed(4)}, ${state.loc.lon.toFixed(4)}`;
  store.set("ms.last", state.loc);
  renderSaved();
  if (!opts.noLoad) load();
}

// Țara locului schimbă unitățile implicite; redesenăm doar dacă s-au schimbat.
function setCountry(cc, quiet) {
  if (!state.loc) return;
  state.loc.cc = cc ? String(cc).toUpperCase() : state.loc.cc;
  const before = JSON.stringify(state.units);
  applyUnits();
  if (!quiet && JSON.stringify(state.units) !== before) { renderSettings(); renderNow(); if (state.results.length) render(); }
}
async function reverseName(lat, lon) {
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${(+lat).toFixed(3)}&longitude=${(+lon).toFixed(3)}&localityLanguage=${state.lang}`);
    const j = await r.json();
    return { name: j.locality || j.city || j.principalSubdivision || null, cc: j.countryCode || null };
  } catch (e) { return { name: null, cc: null }; }
}

function showNoLoc() {
  $("#placeName").textContent = t("noLocTitle");
  $("#placeCoords").textContent = "";
  $("#now").hidden = true;
  $("#status").hidden = true;
  $("#days").innerHTML = "";
  $("#noLoc").hidden = false;
}

// Locația curentă a telefonului. La pornire, fără locație: ultimul loc folosit sau ecranul de căutare.
// La pornire, dacă există un loc folosit anterior, îl arătăm imediat și căutăm locația exactă în fundal.
function locateMe(atStartup) {
  const last = atStartup ? store.get("ms.last", null) : null;
  const hasLast = !!(last && isFinite(last.lat));
  const coordsText = () => state.loc ? `${state.loc.lat.toFixed(4)}, ${state.loc.lon.toFixed(4)}` : "";
  if (hasLast) { state.mode = "manual"; setLoc(last); $("#placeCoords").textContent = t("locating"); }
  else { $("#placeName").textContent = t("locating"); $("#placeCoords").textContent = ""; }
  const startLoc = state.loc;
  // Browserul nu răspunde deloc cât timp cererea de permisiune stă neatinsă (timeout-ul pornește abia după „Permite”),
  // așa că „Se caută locația…” putea rămâne pe ecran la nesfârșit. După LOC_SOFT_MS arătăm ce avem (ultimul loc sau
  // locul aproximativ după conexiune), dar acceptăm în continuare GPS-ul dacă vine mai târziu.
  let softDone = false, softLoc = null, settled = false;
  const fail = async (soft) => {
    if (state.loc !== startLoc || (softDone && !soft && softLoc)) return;   // alt loc ales între timp, sau deja rezolvat provizoriu
    if (atStartup) {
      if (hasLast) { $("#placeCoords").textContent = coordsText(); return; }
      const ip = softDone && !soft ? null : await ipLocation();
      if (state.loc !== startLoc) return;
      if (ip) { state.mode = "manual"; setLoc(ip); softLoc = state.loc; toast(t("toastApprox")); track("loc/approx", "Location: approximate", true); }
      else if (!soft) { showNoLoc(); track("loc/none", "Location: none", true); }
    } else {
      $("#placeName").textContent = state.loc ? (state.loc.name || t("myLocation")) : t("noLocTitle");
      $("#placeCoords").textContent = coordsText();
      if (!soft) toast(t("toastNoLoc"));
    }
  };
  const softTimer = setTimeout(() => { if (!settled) { softDone = true; fail(true); } }, LOC_SOFT_MS);
  getPosition().then(async pos => {
    settled = true; clearTimeout(softTimer);
    if (state.loc !== startLoc && !(softLoc && state.loc === softLoc)) return;
    const lat = pos.coords.latitude, lon = pos.coords.longitude;
    state.mode = "gps"; state.chosen = false; updateAwayPill();
    track("loc/gps", "Location: GPS", true);
    if (hasLast && near(state.loc, { lat, lon })) {
      // același loc ca data trecută: păstrăm prognoza afișată, actualizăm doar coordonatele
      state.loc.lat = lat; state.loc.lon = lon; store.set("ms.last", state.loc);
      $("#placeCoords").textContent = coordsText();
      if (!state.loc.cc) reverseName(lat, lon).then(rv => { if (rv.cc && state.loc && state.loc.lat === lat) { setCountry(rv.cc); store.set("ms.last", state.loc); } });
      return;
    }
    setLoc({ lat, lon, name: null });
    const rv = await reverseName(lat, lon);
    if (state.loc && state.loc.lat === lat) {
      if (rv.name) { state.loc.name = rv.name; $("#placeName").textContent = rv.name; }
      if (rv.cc) setCountry(rv.cc);
      store.set("ms.last", state.loc);
    }
  }, () => { settled = true; clearTimeout(softTimer); fail(false); });
}
const LOC_SOFT_MS = 10000;

/* În aplicația Android/iOS folosim pluginurile native; în browser, API-urile web. */
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

/* ---------- statistici anonime (GoatCounter: fără cookie-uri, fără date personale, fără coordonate) ---------- */
const PLATFORM = NATIVE ? ((window.Capacitor.getPlatform && window.Capacitor.getPlatform()) || "app") : "web";
const sentEvents = new Set();
function track(path, title, isEvent) {
  if (isEvent && sentEvents.has(path)) return;   // fiecare eveniment o singură dată pe deschidere
  if (isEvent) sentEvents.add(path);
  let tries = 0;
  const go = () => {
    const gc = window.goatcounter;
    if (gc && gc.count) { try { gc.count({ path, title: title || path, event: !!isEvent }); } catch (e) {} return; }
    if (++tries < 50) setTimeout(go, 200);   // scriptul se încarcă asincron; renunțăm după 10 s
  };
  go();
}
const plugin = name => (NATIVE && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null;
const PUBLIC_URL = "https://vitalicmalachi-ops.github.io/meteo-santier/";
// Locație aproximativă după conexiune (orașul), când telefonul nu dă GPS și nu există un loc folosit anterior.
async function ipLocation() {
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=${state.lang}`);
    const j = await r.json();
    if (!isNum(j.latitude) || !isNum(j.longitude) || (j.latitude === 0 && j.longitude === 0)) return null;
    return { lat: j.latitude, lon: j.longitude, name: j.city || j.locality || j.principalSubdivision || null, cc: j.countryCode || null };
  } catch (e) { return null; }
}
async function getPosition() {
  const opts = { enableHighAccuracy: false, timeout: 25000, maximumAge: 300000 };
  const G = plugin("Geolocation");
  if (G) {
    const perm = await G.checkPermissions().catch(() => null);
    if (!perm || perm.coarseLocation !== "granted") {
      const r = await G.requestPermissions({ permissions: ["coarseLocation"] }).catch(() => null);
      if (!r || r.coarseLocation !== "granted") throw new Error("denied");
    }
    // Pluginul folosește serviciile Google; dacă ele nu răspund, încercăm localizarea standard a sistemului.
    try { return await G.getCurrentPosition(opts); } catch (e) { return webPosition(Object.assign({}, opts, { timeout: 15000 })); }
  }
  return webPosition(opts);
}
function webPosition(opts) {
  if (!navigator.geolocation) return Promise.reject(new Error("unsupported"));
  return new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, opts));
}

let searchT = null;
function openSearch() {
  const bx = $("#searchBox"); bx.hidden = false;
  $("#btnSearch").setAttribute("aria-expanded", "true");
  $("#q").focus();
}
async function doSearch(q) {
  const box = $("#results");
  if (q.trim().length < 2) { box.innerHTML = ""; return; }
  try {
    const j = await fetchJson(`${GEO_API}?name=${encodeURIComponent(q.trim())}&count=8&language=${state.lang}&format=json`);
    const list = j.results || [];
    box.innerHTML = list.length ? list.map((r, i) => `<button type="button" data-i="${i}">${esc(r.name)} <small>${esc([r.admin1, r.country].filter(Boolean).join(", "))}</small></button>`).join("")
      : `<div class="note">${esc(t("noResults"))}</div>`;
    box.querySelectorAll("button").forEach(b => b.onclick = () => {
      const r = list[+b.dataset.i];
      state.mode = "manual"; state.chosen = true;
      setLoc({ lat: r.latitude, lon: r.longitude, name: r.name, cc: r.country_code || null });
      $("#searchBox").hidden = true; $("#btnSearch").setAttribute("aria-expanded", "false"); $("#q").value = ""; box.innerHTML = "";
    });
  } catch (e) { box.innerHTML = `<div class="note">${esc(t("searchFail"))}</div>`; }
}

function shareUrl() {
  if (NATIVE) return PUBLIC_URL;
  const u = new URL(location.href.split("#")[0]); u.search = ""; return u.toString();
}

function renderSaved() {
  const list = store.get("ms.saved", []);
  $("#saved").innerHTML = list.map((s, i) => {
    const cur = state.loc && Math.abs(s.lat - state.loc.lat) < 1e-3 && Math.abs(s.lon - state.loc.lon) < 1e-3;
    return `<button type="button" data-i="${i}" aria-current="${cur}">${esc(s.name)}</button>`;
  }).join("");
  $("#saved").querySelectorAll("button").forEach(b => b.onclick = () => { state.mode = "manual"; state.chosen = true; setLoc(list[+b.dataset.i]); updateAwayPill(); });
}

let toastT = null;
function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- pornire ---------- */
/* ---------- actualizare automată ----------
   Telefonul poate păstra fișierele vechi în cache. La pornire și la revenirea în aplicație citim version.json
   fără cache; dacă versiunea publicată e alta decât cea rulată, reîncărcăm pagina cu o adresă nouă (ocolește cache-ul). */
const APP_VERSION = "20261217-152045";
async function checkVersion() {
  if (NATIVE || location.protocol === "file:") return;   // aplicația Android are fișierele în pachet; se actualizează prin magazin
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    const j = await r.json();
    if (!j.v || j.v === APP_VERSION) return;
    let tried = null; try { tried = sessionStorage.getItem("ms.reloadFor"); } catch (e) {}
    if (tried === j.v) return;                            // o singură încercare pe versiune, fără bucle
    try { sessionStorage.setItem("ms.reloadFor", j.v); } catch (e) {}
    location.replace(`${location.pathname}?v=${encodeURIComponent(j.v)}`);
  } catch (e) {}
}

function init() {
  document.body.insertAdjacentHTML("afterbegin", WX_DEFS);   // degradeurile pictogramelor de vreme
  checkVersion();
  // fără semnal aplicația se deschide din copia salvată de sw.js (doar pe site; aplicația Android are fișierele în pachet)
  if (!NATIVE && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost"))
    navigator.serviceWorker.register("sw.js").catch(() => {});
  store.del("ms.cache"); store.del("ms.cache2"); store.del("ms.cache3"); store.del("ms.work"); store.del("ms.limitsOpen");   // date vechi, nu se mai folosesc
  applyStatic();
  renderSettings();
  loadAccuracy();
  $("#btnLocate").onclick = () => { state.chosen = false; updateAwayPill(); locateMe(false); };
  new IntersectionObserver(es => { state.headerOut = !es[0].isIntersecting; updateAwayPill(); }).observe(document.querySelector("header"));
  $("#btnSearch").onclick = () => {
    const bx = $("#searchBox");
    if (bx.hidden) openSearch(); else { bx.hidden = true; $("#btnSearch").setAttribute("aria-expanded", "false"); }
  };
  $("#noLocBtn").onclick = openSearch;
  $("#q").addEventListener("input", e => { clearTimeout(searchT); searchT = setTimeout(() => doSearch(e.target.value), 350); });
  $("#btnShare").onclick = () => {
    const url = shareUrl();
    const S = plugin("Share");
    if (S) { S.share({ title: t("brand"), text: t("tagline"), url }).catch(() => {}); return; }
    const fb = () => { const n = $("#shareFallback"); n.hidden = false; n.innerHTML = `${esc(t("copyManual"))} <input readonly value="${esc(url)}">`; const i = n.querySelector("input"); i.focus(); i.select(); };
    try { navigator.clipboard.writeText(url).then(() => toast(t("toastCopied")), fb); } catch (e) { fb(); }
  };
  $("#btnSave").onclick = () => {
    if (!state.loc) return;
    const list = store.get("ms.saved", []);
    if (list.some(s => Math.abs(s.lat - state.loc.lat) < 1e-3 && Math.abs(s.lon - state.loc.lon) < 1e-3)) { toast(t("toastAlreadySaved")); return; }
    const name = state.loc.name || t("placeN", { n: list.length + 1 });
    list.push({ lat: state.loc.lat, lon: state.loc.lon, name, cc: state.loc.cc || null });
    store.set("ms.saved", list.slice(-8)); renderSaved(); toast(t("toastSaved", { name }));
  };

  // Oricine deschide aplicația (și din link) vede vremea de unde se află.
  // Coordonatele dintr-un link vechi servesc doar ca rezervă dacă telefonul nu dă locația.
  const p = new URLSearchParams(location.search);
  const lat = parseFloat(p.get("lat")), lon = parseFloat(p.get("lon"));
  if (isFinite(lat) && isFinite(lon)) store.set("ms.last", { lat, lon, name: p.get("n") || null });
  if (location.search) history.replaceState(null, "", location.pathname);
  track("/" + PLATFORM, `${t("brand")} · ${PLATFORM}`);
  track(`lang/${state.lang}`, `Language: ${state.lang}`, true);
  locateMe(true);

  // Aplicația de pe ecranul principal rămâne deschisă în fundal: la revenire după 15 min reîmprospătăm.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
    checkVersion();
    if (state.radar && Date.now() - state.radar.at > 8 * 60 * 1000) updateRadar(true); else renderRadar();
    if (hiddenAt && Date.now() - hiddenAt > 15 * 60 * 1000) {
      if (state.mode === "gps") locateMe(false); else if (state.loc) load(true);
    }
  });
  setInterval(() => { if (document.visibilityState === "visible" && state.loc) load(true); }, CACHE_MIN * 60 * 1000);
}

if (typeof window !== "undefined" && window.document && !window.__TEST__) init();
