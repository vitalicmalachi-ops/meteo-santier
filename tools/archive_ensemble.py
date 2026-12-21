"""Arhivă zilnică a prognozei de ansamblu (probabilitatea de ploaie), pentru verificare ulterioară.

Open-Meteo nu păstrează rulările vechi ale ansamblurilor (nu există „previous runs” pentru ele), așa că le salvăm noi:
în fiecare dimineață, pentru stațiile de verificare, probabilitatea ca în fiecare perioadă de 12 ore (06–18 și 18–06 UTC)
din următoarele 7 zile să cadă ≥ 1 mm, la fiecare ansamblu. După câteva săptămâni, tools/verify_ensemble.py
compară aceste probabilități cu observațiile SYNOP (fiabilitate, scor Brier).

Rulare: python3 tools/archive_ensemble.py data/ensemble_archive.json
"""
import json, sys, time, os, urllib.request, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from verify_leadtime import STATIONS   # aceleași stații (Moldova + Europa)

ENS = ["ecmwf_ifs025", "gfs025", "icon_seamless"]
THR = 1.0
UA = {"User-Agent": "meteo-santier-archive-ensemble (github.com/vitalicmalachi-ops/meteo-santier)"}
API = "https://ensemble-api.open-meteo.com/v1/ensemble"

def get(url):
    for i in range(4):
        try: return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read())
        except Exception as e:
            if i == 3: raise
            time.sleep(10 * (i + 1))

def main(path):
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    run = now.strftime("%Y-%m-%d")
    try: arch = json.load(open(path, encoding="utf-8"))
    except Exception: arch = {"about": "probabilitatea de ≥1 mm în 12 ore (perioade care se termină la 06 și 18 UTC), din membrii ansamblurilor", "runs": {}}
    if run in arch["runs"]: print("deja arhivat", run); return
    out = {}
    for st in STATIONS:
        try:
            j = get(f"{API}?latitude={st['lat']}&longitude={st['lon']}&models={','.join(ENS)}&hourly=precipitation&timezone=GMT&forecast_days=8")
        except Exception as e:
            print("eroare", st["name"], e); continue
        h = j.get("hourly", {}); times = [dt.datetime.fromisoformat(t) for t in h.get("time", [])]
        res = {}
        for e in ENS:
            suf = {"ecmwf_ifs025": "ecmwf_ifs025_ensemble", "gfs025": "ncep_gefs025", "icon_seamless": "icon_seamless_eps"}[e]
            keys = [k for k in h if k.startswith("precipitation") and k.endswith("_" + suf)]
            if not keys: continue
            per = {}
            end = dt.datetime.combine(now.date(), dt.time(18)) if now.hour < 18 else dt.datetime.combine(now.date() + dt.timedelta(days=1), dt.time(6))
            while end <= dt.datetime.combine(now.date() + dt.timedelta(days=7), dt.time(18)):
                idx = [i for i, t in enumerate(times) if end - dt.timedelta(hours=12) < t <= end]
                wet = n = 0
                for k in keys:
                    v = [h[k][i] for i in idx if h[k][i] is not None]
                    if len(v) < 10: continue
                    n += 1; wet += sum(v) >= THR
                if n: per[end.strftime("%Y-%m-%dT%H")] = round(wet / n, 3)
                end += dt.timedelta(hours=12)
            res[e] = per
        out[st["id"]] = res
        time.sleep(0.5)
    if not out: sys.exit("nimic arhivat")
    arch["runs"][run] = out
    # păstrăm ultimele 400 de zile
    for k in sorted(arch["runs"])[:-400]: del arch["runs"][k]
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    json.dump(arch, open(path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("arhivat", run, len(out), "stații")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data/ensemble_archive.json")
