#!/bin/sh
set -e

# ==============================================================================
# iBanking Local Development Multi-Database Initialization Script
# Provisions 6 isolated logical databases with unprivileged service roles.
# Cross-service database access is strictly prohibited at the PostgreSQL RBAC level.
# ==============================================================================

echo "[init-banking-logical-dbs] Provisioning isolated Banking logical databases..."

for svc in account payment verification ledger notification reconciliation; do
  DB_NAME="${svc}_db"
  DB_USER="${svc}_user"
  DB_PASS="${svc}_password"

  echo "[init-banking-logical-dbs] Creating user '$DB_USER' and database '$DB_NAME'..."

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
    DO \$\$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '$DB_USER') THEN
        CREATE ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASS';
      END IF;
    END
    \$\$;

    SELECT 'CREATE DATABASE $DB_NAME WITH OWNER $DB_USER'
    WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$DB_NAME')\gexec

    REVOKE ALL ON DATABASE $DB_NAME FROM PUBLIC;
    GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER;
EOSQL
done

echo "[init-banking-logical-dbs] All 6 isolated Banking logical databases successfully provisioned."
