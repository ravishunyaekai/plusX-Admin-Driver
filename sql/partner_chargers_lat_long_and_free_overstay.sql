-- Partner chargers: exact charger location + free-charger overstay support.
-- Run once on existing DBs.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_chargers_lat_long_and_free_overstay.sql

ALTER TABLE partner_chargers
    ADD COLUMN latitude DECIMAL(10, 6) NULL DEFAULT NULL COMMENT 'Exact charger latitude' AFTER overstay_starts_in,
    ADD COLUMN longitude DECIMAL(10, 6) NULL DEFAULT NULL COMMENT 'Exact charger longitude' AFTER latitude,
    MODIFY COLUMN overstay_charge_per_min DECIMAL(10, 4) NULL DEFAULT NULL
        COMMENT 'Required for Free and Paid chargers',
    MODIFY COLUMN overstay_starts_in DECIMAL(10, 2) NULL DEFAULT NULL
        COMMENT 'Minutes before overstay billing starts; required for Free and Paid',
    MODIFY COLUMN charging_mode VARCHAR(20) NOT NULL DEFAULT 'auto'
        COMMENT 'auto (Open) | manual (User-Based)';
