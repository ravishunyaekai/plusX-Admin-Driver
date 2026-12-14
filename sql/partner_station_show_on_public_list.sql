-- Existing partner charger databases: add the station public-list flag.
-- Run once. Skip if show_on_public_list already exists (TINYINT 1=Yes, 0=No).
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_station_show_on_public_list.sql

ALTER TABLE partner_charging_stations
    ADD COLUMN show_on_public_list TINYINT(1) NOT NULL DEFAULT 0
        COMMENT '1=Yes, 0=No — Show on Public Charging Station List'
        AFTER station_status;
