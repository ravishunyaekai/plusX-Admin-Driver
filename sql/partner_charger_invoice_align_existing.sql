-- Align existing partner_charger_invoice (per-session style) with monthly invoice APIs.

ALTER TABLE partner_charger_invoice
    ADD COLUMN billing_month VARCHAR(40) NULL COMMENT 'e.g. December - 2026' AFTER station_name;

ALTER TABLE partner_charger_invoice
    ADD COLUMN mobile_number VARCHAR(20) NULL AFTER customer_email;

ALTER TABLE partner_charger_invoice
    ADD COLUMN customer_address TEXT NULL AFTER customer_email;

ALTER TABLE partner_charger_invoice
    ADD COLUMN no_of_session INT UNSIGNED NOT NULL DEFAULT 0 AFTER billing_month;

ALTER TABLE partner_charger_invoice
    ADD COLUMN kwh_allocated DECIMAL(10, 3) NOT NULL DEFAULT 0.000 AFTER total_consumption;

ALTER TABLE partner_charger_invoice
    MODIFY COLUMN booking_id VARCHAR(50) NULL DEFAULT NULL;

ALTER TABLE partner_charger_invoice
    MODIFY COLUMN rider_id VARCHAR(50) NULL DEFAULT NULL;

ALTER TABLE partner_charger_invoice
    ADD UNIQUE KEY uq_partner_inv_customer_station_month (customer_id, station_id, billing_month);