.PHONY: up down ps logs lint typecheck test-unit test-integration test-concurrency test-contract test-e2e test build

BASE_URL ?= http://localhost
export E2E_BASE_URL := $(BASE_URL)

# --- Docker Stack ---
up:
	docker compose up --build -d

down:
	docker compose down -v

ps:
	docker compose ps

logs:
	docker compose logs -f

# --- Static Checks ---
lint:
	cd apps/web && npm run lint

typecheck:
	cd apps/web && npm run typecheck
	cd apps/api && npx tsc --noEmit

# --- Test Pyramid ---
test-unit:
	cd tests && npm run test:unit

test-integration:
	cd tests && npm run test:integration

test-concurrency:
	cd tests && npm run test:concurrency

test-contract:
	cd tests && npm run test:contract

test-e2e:
	cd tests/e2e && npm test

# --- คำสั่งเดียวรันครบทุกชั้น ---
test: lint typecheck test-unit test-integration test-concurrency test-contract test-e2e

# --- Production Build ---
build:
	cd apps/web && npm run build
	cd apps/api && npm run build
	docker compose build