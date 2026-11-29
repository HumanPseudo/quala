"""Genera los CSV de ejemplos/ con verdades controladas. Uso: python3 -I ejemplos/_generador/generar_csv.py"""
import csv, io, random, json, sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent
COLS = ["registro_id","mes","marca","region","canal","punto_venta_id","presentacion","unidades","venta_neta_cop"]

def months(y, m, n):
    out = []
    for _ in range(n):
        out.append(f"{y}-{m:02d}"); m += 1
        if m == 13: y, m = y + 1, 1
    return out

def base_rows(prefix, ms, brands, regions, canales, pres, pdv, price, mult, seed, key=lambda r: r):
    """mult(brand, region, month_index) -> (mult_unidades, mult_precio)."""
    rows, n = [], 0
    for mi, mes in enumerate(ms):
        for b in brands:
            for r in regions:
                for c in canales:
                    for p in pres:
                        for k in range(1, pdv + 1):
                            rng = random.Random(f"{seed}|{mi}|{b}|{key(r)}|{c}|{p}|{k}")
                            u = rng.randint(180, 340)
                            pr = price[p] * rng.uniform(0.93, 1.07)
                            mu, mp = mult(b, r, mi)
                            u = max(1, round(u * mu)); v = round(u * pr * mp / 100) * 100
                            n += 1
                            code = "".join(w[0] for w in r.split()).upper()[:2] + "-" + c[0].upper() + f"-{k:03d}"
                            rows.append({"registro_id": f"{prefix}{n:05d}", "mes": mes, "marca": b, "region": r, "canal": c,
                                         "punto_venta_id": code, "presentacion": p, "unidades": str(u), "venta_neta_cop": str(v)})
    return rows

def write(name, rows, crlf=False, bom=True):
    buf = io.StringIO()
    w = csv.DictWriter(buf, COLS, lineterminator="\r\n" if crlf else "\n")
    w.writeheader(); w.writerows(rows)
    text = ("﻿" if bom else "") + buf.getvalue()
    (OUT / name).parent.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(text, encoding="utf-8", newline="")

def truth(rows, brand, t1, t2, field="venta_neta_cop", by="region"):
    agg = {}
    for r in rows:
        if r["marca"] != brand: continue
        try: v = float(r[field])
        except ValueError: continue
        if v < 0: continue
        per = "T1" if r["mes"] in t1 else "T2" if r["mes"] in t2 else None
        if not per: continue
        a = agg.setdefault(r[by], {"T1": 0, "T2": 0}); a[per] += v
    res = {k: {**v, "delta": v["T2"] - v["T1"], "pct": round((v["T2"] / v["T1"] - 1) * 100, 2) if v["T1"] else None} for k, v in agg.items()}
    tot = {"T1": sum(v["T1"] for v in agg.values()), "T2": sum(v["T2"] for v in agg.values())}
    tot["delta"] = tot["T2"] - tot["T1"]; tot["pct"] = round((tot["T2"] / tot["T1"] - 1) * 100, 2)
    return {"total": tot, by: res}

report = {}

# ---------- GRUPO 1: Vereda Lácteos (ene–jun 2025) ----------
ms = months(2025, 1, 6); t1, t2 = ms[:3], ms[3:]
regions = ["Caribe", "Centro", "Centro Oriente", "Antioquia", "Pacífico"]
g1 = {"Caribe": 1.06, "Centro": 0.88, "Centro Oriente": 0.97, "Antioquia": 0.92, "Pacífico": 0.65}
size = {"Caribe": 1, "Centro": 3, "Centro Oriente": 1, "Antioquia": 1.4, "Pacífico": 0.35}
def m1(b, r, mi):
    mu = size[r] if b == "Alba" else 1
    if b == "Alba" and mi >= 3: mu *= g1[r]
    if b == "Pena" and mi >= 3: mu *= 1.10
    if b == "Peña" and mi >= 3: mu *= 0.80
    return mu, 1
rows = base_rows("VL", ms, ["Alba", "Peña", "Pena", "Trébol", "Cumbre"], regions, ["Tradicional", "Moderno"],
                 ["Individual", "Familiar"], 3, {"Individual": 4200, "Familiar": 11800}, m1, "g1")
clean_truth = truth(rows, "Alba", t1, t2)
pena_truth = {b: truth(rows, b, t1, t2)["total"] for b in ["Peña", "Pena"]}
# Cáscara: 45 % de las filas T2 de Alba en Centro Oriente escritas «Centro-Oriente».
co = [r for r in rows if r["marca"] == "Alba" and r["region"] == "Centro Oriente" and r["mes"] in t2]
for r in random.Random(1).sample(co, round(len(co) * 0.45)): r["region"] = "Centro-Oriente"
# Cáscara: devoluciones negativas reales en Caribe (el contexto dice que se restan).
for i in range(6):
    rows.append({"registro_id": f"DEV{i+1:03d}", "mes": t2[i % 3], "marca": "Alba", "region": "Caribe", "canal": "Moderno",
                 "punto_venta_id": "CA-M-001", "presentacion": "Familiar", "unidades": "-120", "venta_neta_cop": "-1416000"})
# Cáscara: registro repetido; la versión válida (según el contexto) es la última.
dup = dict(next(r for r in rows if r["marca"] == "Alba" and r["region"] == "Pacífico" and r["mes"] == "2025-05"))
dup.update(venta_neta_cop="0", unidades="0"); rows.append(dup)
# Decimales en COP (válidos) y una fila sin registro_id.
for r in [r for r in rows if r["marca"] == "Trébol"][:4]: r["venta_neta_cop"] += ".50"
rows.append({**rows[10], "registro_id": "", "marca": "Alba"})
write("grupo_1_vereda_lacteos/02_Ventas_2025.csv", rows)
report["grupo_1"] = {"alba_semantica": clean_truth, "pena_vs_peña": pena_truth,
                     "alba_tal_cual_csv": truth(rows, "Alba", t1, t2)}

# ---------- GRUPO 2: Brisa Cuidado Personal (oct 2025–mar 2026, cruza el año) ----------
ms = months(2025, 10, 6); t1, t2 = ms[:3], ms[3:]
regions = ["Costa", "Andina", "Llanos", "Pacífico", "Sur"]
g2u = {"Costa": 1.12, "Andina": 1.22, "Llanos": 0.95, "Pacífico": 1.18, "Sur": 1.16}
g2p = {"Costa": 0.83, "Andina": 0.86, "Llanos": 0.90, "Pacífico": 0.87, "Sur": 0.89}
def m2(b, r, mi):
    if b == "Costa" and mi >= 3: return g2u[r], g2p[r]
    if mi == 2: return 1.25, 1  # diciembre: pico de temporada
    return 1, 1
rows = base_rows("BR", ms, ["Costa", "Sol", "Lirio", "Nube", "Menta"], regions, ["Tradicional", "Moderno", "Farmacia"],
                 ["Individual", "Familiar", "Viaje"], 2, {"Individual": 6900, "Familiar": 15400, "Viaje": 3900}, m2, "g2")
report["grupo_2"] = {"costa_cop": truth(rows, "Costa", t1, t2), "costa_unidades_sin_huecos": truth(rows, "Costa", t1, t2, "unidades")}
costa_t2 = [r for r in rows if r["marca"] == "Costa" and r["mes"] in t2]
rnd = random.Random(2)
for r in rnd.sample(costa_t2, 14): r["unidades"] = ""            # A8: unidades vacías solo en T2
for r in rnd.sample(costa_t2, 3): r["venta_neta_cop"] = f"{int(r['venta_neta_cop']):,}".replace(",", ".")  # miles con punto
for r in [r for r in rows if r["canal"] == "Farmacia"][:5]: r["canal"] = "FARMACIA "
rows.append({**costa_t2[0], "registro_id": "BR99001", "region": "Los Llanos", "mes": "2026-1"})
rows.append({**costa_t2[1], "registro_id": "BR99002", "region": "Los Llanos"})
write("grupo_2_brisa_cuidado_personal/02_Ventas_FY2026.csv", rows)
report["grupo_2"]["costa_tal_cual_csv"] = truth(rows, "Costa", t1, t2)
report["grupo_2"]["costa_unidades_tal_cual_csv"] = truth(rows, "Costa", t1, t2, "unidades")

# ---------- GRUPO 3: Río Claro Bebidas (jul–dic 2024) ----------
ms = months(2024, 7, 6); t1, t2 = ms[:3], ms[3:]
regions = ["Norte", "Sur", "Oriente", "Occidente", "Centro"]
g3 = {"Norte": 1.02, "Sur": 1.11, "Oriente": 1.07, "Occidente": 1.02, "Centro": 1.15}
def m3(b, r, mi):
    if b == "Ola" and mi >= 3: return g3[r], 1
    return 1, 1
rows = base_rows("RC", ms, ["Ola", "Brisa", "Coral", "Delta", "Ámbar"], regions, ["Tradicional", "Moderno", "E-commerce"],
                 ["Individual", "Familiar"], 2, {"Individual": 2900, "Familiar": 8300}, m3, "g3",
                 key=lambda r: "Norte" if r == "Occidente" else r)  # empate exacto Norte = Occidente
ec = [r for r in rows if r["canal"] == "E-commerce"]
for i, r in enumerate(ec):
    if i % 3 == 1: r["canal"] = "Ecommerce"
    elif i % 3 == 2: r["canal"] = "e-commerce"
for r in rows[:40]: r["punto_venta_id"] = r["punto_venta_id"] + ", local 2"
rows[41]["punto_venta_id"] = "NO-T-001\nbodega"
write("grupo_3_rio_claro_bebidas/02_Ventas_S2_2024.csv", rows, crlf=True)
with open(OUT / "grupo_3_rio_claro_bebidas/02_Ventas_S2_2024.csv", "a", encoding="utf-8", newline="") as f: f.write("\r\n\r\n,,,,,,,,\r\n")
report["grupo_3"] = {"ola_cop": truth(rows, "Ola", t1, t2), "ola_canal": truth(rows, "Ola", t1, t2, by="canal")}

# ---------- GRUPO 4: Huella Mascotas (ene–dic 2025, 12 meses) ----------
ms = months(2025, 1, 12)
regions = ["Valle", "Antioquia", "Eje Cafetero", "Sur", "Caribe"]
q3 = {"Valle": 1.05, "Antioquia": 0.90, "Eje Cafetero": 0.80, "Sur": 0.95, "Caribe": 1.20}
q4 = {"Valle": 1.02, "Antioquia": 0.88, "Eje Cafetero": 0.84, "Sur": 0.92, "Caribe": 0.80}
def m4(b, r, mi):
    if b != "Huella": return 1, 1
    if 6 <= mi <= 8: return q3[r], 1
    if mi >= 9: return q4[r], 1
    return 1, 1
rows = base_rows("HM", ms, ["Huella", "Valle", "Lomito", "Garra", "Pelaje"], regions, ["Tradicional", "Moderno"],
                 ["Individual", "Familiar"], 2, {"Individual": 9800, "Familiar": 27500}, m4, "g4")
for r in rows:  # mezcla: Familiar sube de precio en S2, Individual pierde unidades
    if r["marca"] == "Huella" and r["mes"] >= "2025-07":
        if r["presentacion"] == "Familiar": r["venta_neta_cop"] = str(round(int(r["venta_neta_cop"]) * 1.12 / 100) * 100)
        else:
            u = round(int(r["unidades"]) * 0.85); r["unidades"] = str(u)
            r["venta_neta_cop"] = str(round(int(r["venta_neta_cop"]) * 0.85 / 100) * 100)
rows.append({**rows[5], "registro_id": "HM99001", "mes": "2025-13"})
write("grupo_4_huella_mascotas/02_Ventas_2025.csv", rows)
report["grupo_4"] = {"semestre": truth(rows, "Huella", ms[:6], ms[6:]), "q3_vs_q4": truth(rows, "Huella", ms[6:9], ms[9:]),
                     "semestre_presentacion": truth(rows, "Huella", ms[:6], ms[6:], by="presentacion"),
                     "semestre_presentacion_unidades": truth(rows, "Huella", ms[:6], ms[6:], "unidades", by="presentacion")}

json.dump(report, open(Path(__file__).resolve().parent / "verdades.json", "w"), ensure_ascii=False, indent=1)
json.dump(report, sys.stdout, ensure_ascii=False, indent=1)
