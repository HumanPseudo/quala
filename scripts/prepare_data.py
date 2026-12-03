#!/usr/bin/env python3
"""Genera los datos de ventas derivados que consume el Worker Hono.

Solo biblioteca estándar. Lee el CSV original y construye:
- apps/api/src/data/sales.json: filas crudas del CSV (la limpieza A1–A11 se
  aplica en el Worker, donde también se aplica a los CSV cargados).
- apps/api/src/data/manifest.json: hash, filas, columnas, BOM y modelo local.

Los documentos (PDF, DOCX, MD) los procesa apps/api/scripts/build_corpus.ts con
el mismo extractor que usa la carga de documentos por la API.
"""

from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "apps" / "api" / "src" / "data"

CSV_PATH = RAW / "02_Ventas_2026.csv"
EXPECTED_CSV_SHA = "05a505ecdee72a7e7ad810f81a45d1438856d8c68224f6d8862edb533cf7719a"
EXPECTED_COLUMNS = [
    "registro_id",
    "mes",
    "marca",
    "region",
    "canal",
    "punto_venta_id",
    "presentacion",
    "unidades",
    "venta_neta_cop",
]

MODEL_FILE = "~/.cache/quala/models/qwen2.5-3b-instruct-q4_k_m.gguf"
MODEL_SHA = "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_csv_rows() -> list[dict[str, str]]:
    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        columns = list(reader.fieldnames or [])
        if columns != EXPECTED_COLUMNS:
            raise SystemExit(f"Contrato de columnas inválido: {columns}")
        return [{column: row[column] for column in columns} for row in reader]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    digest = sha256(CSV_PATH)
    if digest != EXPECTED_CSV_SHA:
        raise SystemExit("El SHA-256 del CSV no coincide con el contrato")
    rows = read_csv_rows()
    with CSV_PATH.open("rb") as handle:
        bom_detected = handle.read(3) == b"\xef\xbb\xbf"

    (OUT / "sales.json").write_text(
        json.dumps(rows, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    manifest = {
        "csv_sha256": digest,
        "csv_rows": len(rows),
        "csv_columns": len(EXPECTED_COLUMNS),
        "bom_detected": bom_detected,
        "source_files": {
            CSV_PATH.name: {"sha256": digest, "bytes": CSV_PATH.stat().st_size},
        },
        "model": {
            "local_file": MODEL_FILE,
            "local_sha256": MODEL_SHA,
            "quant": "Q4_K_M",
        },
    }
    (OUT / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"OK: {len(rows)} filas, CSV {digest[:12]}…")


if __name__ == "__main__":
    main()
