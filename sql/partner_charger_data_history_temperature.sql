-- Add temperature to existing partner_charger_data_history (IoT meter samples).
-- Run once. Skip if the column already exists.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_charger_data_history_temperature.sql

ALTER TABLE partner_charger_data_history
    ADD COLUMN temperature DECIMAL(6, 2) NULL DEFAULT NULL COMMENT '[IoT] °C' AFTER current;
