"""Crea el usuario de login local en apps/api/.dev.vars si todavía no existe.

Uso: python3 scripts/crear_usuario.py [usuario]
- Sin usuario configurado: escribe DEMO_USER y una DEMO_PASSWORD aleatoria y las muestra una vez.
- Con usuario ya configurado: no cambia nada (es seguro repetirlo).
Para cambiar la contraseña, borra la línea DEMO_PASSWORD de .dev.vars y vuelve a ejecutarlo.
"""

import os
import re
import secrets
import sys
from pathlib import Path

DEV_VARS = Path(__file__).resolve().parent.parent / "apps" / "api" / ".dev.vars"


def valor(texto: str, clave: str) -> str:
    match = re.search(rf"^{clave}=(.*)$", texto, re.M)
    return match.group(1).strip() if match else ""


def fijar(texto: str, clave: str, nuevo: str) -> str:
    linea = f"{clave}={nuevo}"
    # Reemplaza la línea activa o comentada; si no existe, la agrega al final.
    patron = re.compile(rf"^#?\s*{clave}=.*$", re.M)
    if patron.search(texto):
        return patron.sub(linea, texto, count=1)
    return texto.rstrip("\n") + f"\n{linea}\n"


def main() -> int:
    if not DEV_VARS.exists():
        print(f"No existe {DEV_VARS}; ejecuta primero `make env`.", file=sys.stderr)
        return 1
    texto = DEV_VARS.read_text(encoding="utf-8")
    usuario = valor(texto, "DEMO_USER")
    if usuario and valor(texto, "DEMO_PASSWORD"):
        print(f"Usuario de login ya configurado: {usuario} (contraseña en apps/api/.dev.vars).")
        return 0

    usuario = usuario or (sys.argv[1] if len(sys.argv) > 1 else "demo")
    if not re.fullmatch(r"[A-Za-z0-9._@-]{1,64}", usuario):
        print("Usuario no válido: usa letras, números o . _ @ - (máximo 64).", file=sys.stderr)
        return 1
    clave = secrets.token_urlsafe(12)
    if "DEMO_USER" not in texto:
        texto = texto.rstrip("\n") + "\n\n# Login: con estas dos variables la app pide usuario y contraseña.\n"
    texto = fijar(texto, "DEMO_USER", usuario)
    texto = fijar(texto, "DEMO_PASSWORD", clave)
    DEV_VARS.write_text(texto, encoding="utf-8")
    os.chmod(DEV_VARS, 0o600)
    print("Usuario de login creado (guárdalo; no se vuelve a mostrar):")
    print(f"  usuario:    {usuario}")
    print(f"  contraseña: {clave}")
    print("Reinicia `make dev` si ya estaba corriendo.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
