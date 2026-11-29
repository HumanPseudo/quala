.PHONY: help setup install data db reset-db env user dev api web llm test typecheck lint audit build verify

MODEL_DIR  ?= $(HOME)/.cache/quala/models
MODEL      ?= $(MODEL_DIR)/qwen2.5-3b-instruct-q4_k_m.gguf
LLAMA_BIN  ?= $(HOME)/.cache/quala/llama.cpp/build/bin/llama-server

help: ## Lista los comandos
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

setup: install data db env user ## Instala, prepara datos, migra D1, crea .dev.vars y el usuario de login

install: ## Instala dependencias npm
	npm install

data: ## Genera sales.json, manifest y corpus desde data/raw
	npm run prepare:data

db: ## Aplica migraciones D1 locales
	npm run db:migrate:local -w @quala/api

reset-db: ## Borra la base D1 local (datasets y documentos subidos) y la recrea
	rm -rf apps/api/.wrangler/state/v3/d1
	npm run db:migrate:local -w @quala/api

env: ## Crea apps/api/.dev.vars desde el ejemplo si no existe
	@test -f apps/api/.dev.vars || (cp apps/api/.dev.vars.example apps/api/.dev.vars && echo "Creado apps/api/.dev.vars")

user: env ## Crea el usuario de login en .dev.vars si no existe (muestra la contraseña una vez)
	python3 -I scripts/crear_usuario.py

dev: ## Levanta API (8787) y web (4321)
	npm run dev

api: ## Solo la API
	npm run dev:api

web: ## Solo la web
	npm run dev:web

llm: ## Levanta llama-server local (puerto 8080)
	$(LLAMA_BIN) -m $(MODEL) --host 127.0.0.1 --port 8080 -c 8192 --n-gpu-layers 0 \
		--alias qwen2.5-3b-instruct-q4_k_m

test: ## Tests de la API
	npm test

typecheck: ## Typecheck API y web
	npm run typecheck

lint: ## Lint (Biome)
	npm run lint

audit: ## Vulnerabilidades de dependencias
	npm run audit

build: ## Build de la web
	npm run build

verify: ## Datos + lint + typecheck + tests + build + auditoría
	npm run verify
