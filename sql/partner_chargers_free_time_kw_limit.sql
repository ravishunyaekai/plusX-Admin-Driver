-- Partner chargers: free-session time limit (minutes) and energy limit (kWh).
-- Charging stops automatically when either configured limit is reached.
-- Run once on existing DBs.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_chargers_free_time_kw_limit.sql

ALTER TABLE partner_chargers
    ADD COLUMN time_limit DECIMAL(10, 2) NULL DEFAULT NULL
        COMMENT 'Free charger session time limit in minutes; charging stops when reached' AFTER unit_price,
    ADD COLUMN kw_limit DECIMAL(10, 3) NULL DEFAULT NULL
        COMMENT 'Free charger session energy limit in kWh; charging stops when reached' AFTER time_limit;
