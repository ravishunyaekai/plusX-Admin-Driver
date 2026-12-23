-- Partner customers: per-session time limit (minutes) and energy limit (kWh).
-- Run once on existing DBs.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_customer_session_limits.sql

ALTER TABLE partner_charger_customers
    ADD COLUMN session_time_limit INT UNSIGNED NOT NULL DEFAULT 0
        COMMENT 'Per session time limit in minutes' AFTER kwh_allocation_per_month,
    ADD COLUMN session_kwh_limit DECIMAL(10, 3) NOT NULL DEFAULT 0.000
        COMMENT 'Per session kWh limit' AFTER session_time_limit;
