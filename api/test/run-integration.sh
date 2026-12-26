#!/usr/bin/env bash
# Runs the integration suites one after another against a disposable local
# PostgreSQL (each suite creates and drops its own database).
# Usage: TEST_DATABASE_URL=postgres://user:pass@localhost:5432/postgres npm run test:integration
set -uo pipefail
: "${TEST_DATABASE_URL:?Use TEST_DATABASE_URL with a disposable local PostgreSQL}"
for name in ACCESS AUTH FISCAL KITS LINKS OAUTH ORDER PRODUCTS PRODUCT_REMOVAL WEBHOOK; do
  export "${name}_TEST_DATABASE_URL=$TEST_DATABASE_URL"
done
export WEBHOOK_TEST_REDIS_PORT="${WEBHOOK_TEST_REDIS_PORT:-6379}"
cd "$(dirname "$0")/.."
suites=(
  auth/sessions
  access/access
  oauth/pkce
  products/removal
  kits/kits
  links/validate
  orders/marketplace-order
  orders/order-fiscal-data
  orders/shipment-type
  webhooks/webhooks
  fiscal/fiscal
  fiscal/fiscal-channels
  fiscal/fiscal-documents
  fiscal/fiscal-issuance
  fiscal/fiscal-issue
  fiscal/fiscal-xml
)
failed=()
for suite in "${suites[@]}"; do
  echo "::group::$suite"
  if node "test/$suite.integration.cjs"; then echo "OK $suite"; else failed+=("$suite"); fi
  echo "::endgroup::"
done
if ((${#failed[@]})); then
  echo "Suítes com falha: ${failed[*]}"
  exit 1
fi
echo "Todas as ${#suites[@]} suítes de integração passaram."
