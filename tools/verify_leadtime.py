# Verificarea prognozei pe zile de anticipare: ce au spus modelele cu 1, 2, 3, 5 și 7 zile înainte
# față de ce au măsurat stațiile meteo (SYNOP prin Ogimet). Spre deosebire de accuracy.py, care verifică
# doar primele ore din fiecare rulare, aici se vede cât de bună e prognoza folosită la planificare.
# Verifică: ploaia pe perioade de 12 ore, minima nopții (îngheț) și rafala maximă a zilei.
# Ieșire: leadtime.json. Rulează în GitHub Actions; se poate rula și local:
#   python tools/verify_leadtime.py leadtime.json 90
import json, sys, time, os, math, urllib.request, datetime as dt

STATIONS = [
    {"id": "33815", "name": "Chișinău", "lat": 47.017, "lon": 28.983},
    {"id": "33745", "name": "Bălți", "lat": 47.783, "lon": 27.950},
    {"id": "33678", "name": "Soroca", "lat": 48.200, "lon": 28.300},
    {"id": "33748", "name": "Cornești", "lat": 47.333, "lon": 28.083},
    {"id": "33829", "name": "Tiraspol", "lat": 46.900, "lon": 29.600},
    {"id": "33883", "name": "Comrat", "lat": 46.300, "lon": 28.633},
    {"id": "33885", "name": "Cahul", "lat": 45.883, "lon": 28.233},
    {"id": "15090", "name": "Iași", "lat": 47.178, "lon": 27.621},
    {"id": "33837", "name": "Odesa", "lat": 46.427, "lon": 30.676},
]
for _s in STATIONS: _s["region"] = "md"   # Moldova și vecinii: aici au fost alese pragurile aplicației
# Alte regiuni din Europa, ca să vedem dacă regulile țin și în alte climate (aplicația e publică).
# Doar stații care raportează precipitațiile pe 12 ore (Marea Britanie și Germania raportează orar sau pe 6 ore, nu se potrivesc).
STATIONS += [dict(s, region="eu") for s in [
    {"id": "15420", "name": "București", "lat": 44.503, "lon": 26.102},
    {"id": "33345", "name": "Kyiv", "lat": 50.402, "lon": 30.451},
    {"id": "12375", "name": "Warszawa", "lat": 52.166, "lon": 20.967},
    {"id": "07149", "name": "Paris-Orly", "lat": 48.725, "lon": 2.359},
    {"id": "08221", "name": "Madrid", "lat": 40.494, "lon": -3.567},
    {"id": "16239", "name": "Roma", "lat": 41.799, "lon": 12.595},
    {"id": "11036", "name": "Wien", "lat": 48.110, "lon": 16.570},
    {"id": "11518", "name": "Praha", "lat": 50.101, "lon": 14.260},
    {"id": "17060", "name": "İstanbul", "lat": 40.977, "lon": 28.821},
    {"id": "13274", "name": "Beograd", "lat": 44.800, "lon": 20.467},
    {"id": "26730", "name": "Vilnius", "lat": 54.634, "lon": 25.286},
]]
REGIONS = {"md": "Moldova și vecini", "eu": "Alte orașe din Europa"}
MODELS = {"ecmwf_ifs025": "ECMWF IFS", "ecmwf_aifs025_single": "ECMWF AIFS", "icon_seamless": "ICON", "gfs_seamless": "GFS",
          "meteofrance_seamless": "ARPEGE", "ukmo_seamless": "UKMO", "gem_seamless": "GEM", "jma_seamless": "JMA",
          "cma_grapes_global": "CMA"}
LEADS = [1, 2, 3, 4, 5, 6, 7]
# Regulile aplicației (app.js): pragul de vot pentru ploaie după zilele de anticipare (RAIN_VOTE),
# minima nopții = cuantila 25% a modelelor, rafala pentru macara/acoperiș = cuantila 75%.
APP_VOTE = {1: 0.5, 2: 0.4, 3: 0.35}
def app_vote(L): return APP_VOTE.get(L, 0.3)
THR, DRIZZLE, OBS_WET = 1.0, 0.2, 1.0       # aceleași praguri ca în aplicație și în accuracy.py
GUST_EVENT = 50.0                             # km/h: rafale care opresc macaraua / acoperișul
DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 90
END = dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)
START = END - dt.timedelta(days=DAYS - 1)
UA = {"User-Agent": "meteo-santier-verify-leadtime (github.com/vitalicmalachi-ops/meteo-santier)"}

def get(url, tries=4):
    err = None
    for k in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read().decode("utf-8", "replace")
        except Exception as e:
            err = e; time.sleep(8 * (k + 1))
    raise err

# ---------- observații SYNOP ----------
TR = {"1": 6, "2": 12, "3": 18, "4": 24, "5": 1, "6": 2, "7": 3, "8": 9, "9": 15}
def rrr(v):
    v = int(v)
    return 0.0 if v == 990 else (v - 990) / 10 if v >= 991 else float(v)
def tgrp(x):
    return None if "/" in x[2:5] or x[1] not in "01" else (-1 if x[1] == "1" else 1) * int(x[2:5]) / 10

def fetch_synops():
    """Toate rapoartele pentru stațiile din listă, cerute pe blocuri (o cerere acoperă mai multe stații)."""
    ids = {s["id"] for s in STATIONS}
    blocks = sorted({i[:3] for i in ids})
    lines = []
    for b in blocks:
        d = START - dt.timedelta(days=1)
        while d <= END + dt.timedelta(days=1):
            e = min(d + dt.timedelta(days=9), END + dt.timedelta(days=1))
            txt = get(f"https://www.ogimet.com/cgi-bin/getsynop?block={b}&begin={d:%Y%m%d}0000&end={e:%Y%m%d}2359")
            lines += [l for l in txt.splitlines() if l[:5] in ids]
            d = e + dt.timedelta(days=1); time.sleep(4)
    return lines

def parse(lines):
    """id -> {datetime UTC: {rr:(mm,h), tmin, gust, ff}}"""
    out = {}
    for l in lines:
        p = l.split(",")
        if len(p) < 7: continue
        sid = p[0]
        try: t = dt.datetime(*map(int, p[1:5]))
        except ValueError: continue
        g = p[6].replace("=", "").split()
        if sid not in g: continue
        i0 = g.index(sid)
        iw = g[i0 - 1][-1] if i0 >= 1 and len(g[i0 - 1]) == 5 else "1"
        kmh = 1.852 if iw in "34" else 3.6
        body = g[i0 + 1:]; o = {}; sec = 1
        for k, x in enumerate(body):
            if x == "333": sec = 3; continue
            if x == "555": sec = 5; continue
            if sec == 5 or len(x) != 5: continue
            if sec == 1:
                if k == 0: o["ix"] = x[1]
                elif k == 1 and "/" not in x[3:5] and x[3:5] != "99": o["ff"] = int(x[3:5]) * kmh
                elif k >= 2 and x[0] == "6" and x[1:4].isdigit() and x[4] in TR: o["rr"] = (rrr(x[1:4]), TR[x[4]])
            elif sec == 3:
                if x[0] == "2" and "tmin" not in o: o["tmin"] = tgrp(x)
                elif x[:3] in ("910", "911") and x[3:].isdigit(): o["gust"] = max(o.get("gust", 0), int(x[3:]) * kmh)
                elif x[0] == "6" and x[1:4].isdigit() and x[4] in TR: o.setdefault("rr", (rrr(x[1:4]), TR[x[4]]))
        if "rr" not in o and o.get("ix") == "3" and t.hour in (0, 6, 12, 18):
            o["rr"] = (0.0, 12 if t.hour in (6, 18) else 6)
        out.setdefault(sid, {})[t] = o
    return out

def rr12(obs, end):
    o = obs.get(end, {}).get("rr")
    if o and o[1] == 12: return o[0]
    m = obs.get(end - dt.timedelta(hours=6), {}).get("rr")
    if o and m and o[1] == 6 and m[1] == 6: return o[0] + m[0]
    return None

# ---------- prognoze din rulările anterioare (Open-Meteo Previous Runs API) ----------
def fetch_model(st, m):
    vars_ = ",".join(f"{v}_previous_day{L}" for v in ("precipitation", "temperature_2m", "wind_gusts_10m") for L in LEADS)
    u = (f"https://previous-runs-api.open-meteo.com/v1/forecast?latitude={st['lat']}&longitude={st['lon']}"
         f"&start_date={START - dt.timedelta(days=1)}&end_date={END + dt.timedelta(days=1)}&hourly={vars_}&models={m}&timezone=GMT")
    H = json.loads(get(u))["hourly"]
    times = [dt.datetime.fromisoformat(x) for x in H["time"]]
    ser = {}
    for k, vals in H.items():
        if k == "time": continue
        base = k.replace("_" + m, "") if k.endswith("_" + m) else k
        var, L = base.rsplit("_previous_day", 1)
        ser[(var, int(L))] = dict(zip(times, vals))
    return ser

_MC = {}
def model_cached(st, m):
    """o singură descărcare pe stație și model, chiar dacă rezumăm de mai multe ori (total + pe regiuni)"""
    k = (st["id"], m)
    if k not in _MC:
        try: _MC[k] = fetch_model(st, m)
        except Exception as e: print("model", st["name"], m, e); _MC[k] = None
        time.sleep(0.5)
    return _MC[k]

def isnum(v): return isinstance(v, (int, float)) and not (isinstance(v, float) and math.isnan(v))
def window(s, end, hours):
    vals = [s.get(end - dt.timedelta(hours=i)) for i in range(hours)]
    return None if any(not isnum(v) for v in vals) else vals
def quant(a, q):
    a = sorted(a); k = (len(a) - 1) * q; f = math.floor(k); c = min(f + 1, len(a) - 1)
    return a[f] + (a[c] - a[f]) * (k - f)
def med(a): return quant(a, 0.5)

# ---------- verificare ----------
def blank(): return {"n": 0, "hit": 0, "miss": 0, "fa": 0, "cn": 0, "brier": 0.0}
def add(c, fc, ob, prob=None):
    c["n"] += 1
    c["hit" if fc and ob else "miss" if ob else "fa" if fc else "cn"] += 1
    if prob is not None: c["brier"] += (prob - (1.0 if ob else 0.0)) ** 2
def scores(c):
    n, h, mi, fa, cn = c["n"], c["hit"], c["miss"], c["fa"], c["cn"]
    if not n: return None
    r = lambda x: round(x, 3) if x is not None else None
    return {"n": n, "events": h + mi, "hit": h, "miss": mi, "false_alarm": fa,
            "accuracy": r((h + cn) / n), "always_no_accuracy": r((fa + cn) / n),
            "pod": r(h / (h + mi)) if h + mi else None, "far": r(fa / (h + fa)) if h + fa else None,
            "csi": r(h / (h + mi + fa)) if h + mi + fa else None, "brier": r(c["brier"] / n) if c["brier"] else None}
def err_scores(pairs):
    if not pairs: return None
    d = [f - o for f, o in pairs]
    return {"n": len(d), "mae": round(sum(abs(x) for x in d) / len(d), 2), "bias": round(sum(d) / len(d), 2)}

_OBS = None
def run(stations=None):
    global _OBS
    if _OBS is None: _OBS = parse(fetch_synops())
    obs_all = _OBS
    stations = stations or STATIONS
    R = {L: {"rain": blank(), "rain_half": blank(), "rain_model": {m: blank() for m in MODELS},
             "tmin": {"median": [], "p25": [], "min": []}, "tmin_model": {m: [] for m in MODELS},
             "frost": {"median": blank(), "p25": blank(), "min": blank()},
             "gust": {"median": [], "p75": [], "max": []}, "gust_model": {m: [] for m in MODELS},
             "gust_event": {"median": blank(), "p75": blank(), "max": blank()}} for L in LEADS}
    per_station = {}
    for st in stations:
        obs = obs_all.get(st["id"], {})
        if not obs: print("fără observații:", st["id"], st["name"]); continue
        mod = {m: model_cached(st, m) for m in MODELS}
        mod = {m: v for m, v in mod.items() if v}
        ps = {L: blank() for L in LEADS}
        # ploaia pe perioade de 12 ore (06–18 și 18–06 UTC)
        end = dt.datetime.combine(START, dt.time(6))
        while end <= dt.datetime.combine(END, dt.time(18)):
            ob = rr12(obs, end)
            if ob is not None:
                for L in LEADS:
                    wet = {}
                    for m, ser in mod.items():
                        v = window(ser.get(("precipitation", L), {}), end, 12)
                        if v is None: continue
                        wet[m] = sum(x for x in v if x >= DRIZZLE) >= THR
                    if len(wet) < 4: continue
                    frac = sum(wet.values()) / len(wet)
                    fc = frac >= app_vote(L) - 1e-9
                    add(R[L]["rain"], fc, ob >= OBS_WET, frac); add(ps[L], fc, ob >= OBS_WET, frac)
                    add(R[L]["rain_half"], frac >= 0.5, ob >= OBS_WET, frac)   # regula veche, pentru comparație
                    for m, w in wet.items(): add(R[L]["rain_model"][m], w, ob >= OBS_WET)
            end += dt.timedelta(hours=12)
        per_station[st["name"]] = {f"day{L}": scores(ps[L]) for L in LEADS}
        # minima nopții: raportul de la 06 UTC (secțiunea 333, grupa 2) față de minima orară 18–06 UTC
        d = START
        while d <= END:
            t06 = dt.datetime.combine(d, dt.time(6)); ob = obs.get(t06, {}).get("tmin")
            if isnum(ob):
                for L in LEADS:
                    mins = {}
                    for m, ser in mod.items():
                        v = window(ser.get(("temperature_2m", L), {}), t06, 13)
                        if v is not None: mins[m] = min(v)
                    if len(mins) < 4: continue
                    a = list(mins.values())
                    for k, f in (("median", med(a)), ("p25", quant(a, 0.25)), ("min", min(a))):
                        R[L]["tmin"][k].append((f, ob)); add(R[L]["frost"][k], f < 0, ob < 0)
                    for m, f in mins.items(): R[L]["tmin_model"][m].append((f, ob))
            # rafala maximă a zilei (00–24 UTC): doar zilele în care stația a raportat rafale
            day_obs = [o for t, o in obs.items() if t.date() == d]
            gusts = [o["gust"] for o in day_obs if "gust" in o]
            if gusts and len(day_obs) >= 6:
                og = max(gusts)
                for L in LEADS:
                    mx = {}
                    for m, ser in mod.items():
                        v = window(ser.get(("wind_gusts_10m", L), {}), dt.datetime.combine(d + dt.timedelta(days=1), dt.time(0)), 24)
                        if v is not None: mx[m] = max(v)
                    if len(mx) < 4: continue
                    a = list(mx.values())
                    for k, f in (("median", med(a)), ("p75", quant(a, 0.75)), ("max", max(a))):
                        R[L]["gust"][k].append((f, og)); add(R[L]["gust_event"][k], f >= GUST_EVENT, og >= GUST_EVENT)
                    for m, f in mx.items(): R[L]["gust_model"][m].append((f, og))
            d += dt.timedelta(days=1)
    out = {}
    for L in LEADS:
        r = R[L]
        out[f"day{L}"] = {
            "rain": scores(r["rain"]), "rain_vote": app_vote(L), "rain_half_vote": scores(r["rain_half"]),
            "rain_models": sorted([{"model": MODELS[m], **scores(c)} for m, c in r["rain_model"].items() if c["n"]], key=lambda x: -(x["csi"] or 0)),
            "tmin": {"app": "p25", **{k: err_scores(v) for k, v in r["tmin"].items()}},
            "frost": {"app": "p25", **{k: scores(c) for k, c in r["frost"].items()}},
            "tmin_models": sorted([{"model": MODELS[m], **err_scores(v)} for m, v in r["tmin_model"].items() if v], key=lambda x: x["mae"]),
            "gust": {"app": "p75", **{k: err_scores(v) for k, v in r["gust"].items()}},
            "gust_event": {"app": "p75", **{k: scores(c) for k, c in r["gust_event"].items()}},
            "gust_models": sorted([{"model": MODELS[m], **err_scores(v)} for m, v in r["gust_model"].items() if v], key=lambda x: x["mae"]),
        }
    return out, per_station

if __name__ == "__main__":
    res, per_station = run()
    if not res["day1"]["rain"]:
        sys.exit("fără date — fișierul rămâne neschimbat")
    # pe regiuni: doar ploaia și minima nopții, pentru comparație
    by_region = {}
    for rg, rname in REGIONS.items():
        sub = [s for s in STATIONS if s.get("region") == rg]
        if not sub: continue
        rr, _ = run(sub)
        by_region[rg] = {"name": rname, "stations": [s["name"] for s in sub],
                         "leads": {k: {"rain": v["rain"], "tmin": v["tmin"].get("p25")} for k, v in rr.items()}}
    # istoric: un rezumat la fiecare rulare, ca să vedem cum se schimbă precizia de la un anotimp la altul
    HIST = os.path.join(os.path.dirname(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "leadtime.json")), "leadtime_history.json")
    try: hist = json.load(open(HIST, encoding="utf-8"))
    except Exception: hist = []
    hist = [h for h in hist if h.get("to") != str(END)]
    hist.append({"to": str(END), "from": str(START), "leads": {k: {"rain_pod": (v["rain"] or {}).get("pod"), "rain_far": (v["rain"] or {}).get("far"),
                 "tmin_mae": (v["tmin"].get("p25") or {}).get("mae"), "tmin_bias": (v["tmin"].get("p25") or {}).get("bias")} for k, v in res.items()},
                 "regions": {rg: {k: (v["rain"] or {}).get("pod") for k, v in r["leads"].items()} for rg, r in by_region.items()}})
    json.dump(hist, open(HIST, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    json.dump({"updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "days": DAYS, "from": str(START), "to": str(END),
               "stations": [s["name"] for s in STATIONS],
               "rule": {"rain_thr_mm_12h": THR, "drizzle_mm_h": DRIZZLE, "obs_wet_mm": OBS_WET, "gust_event_kmh": GUST_EVENT,
                        "consensus": "ploaie dacă cel puțin pragul de vot (rain_vote, după zilele de anticipare) din modele dau ≥ 1 mm în 12 ore"},
               "leads": res, "by_region": by_region, "rain_by_station": per_station},
              open(sys.argv[1] if len(sys.argv) > 1 else "leadtime.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("gata:", sys.argv[1] if len(sys.argv) > 1 else "leadtime.json")
