-- Link a partner customer to the app rider created for direct login.
-- Fresh install: rider_id is already in sql/partner_chargers_admin_tables.sql (CREATE).
-- Live / existing DB: run this file (or sql/queries_01_dec_2026.sql).
--
--   mysql -u USER -p DATABASE < sql/partner_charger_customers_add_rider_id.sql

ALTER TABLE partner_charger_customers
    ADD COLUMN rider_id VARCHAR(50) NULL DEFAULT NULL
        COMMENT 'App login rider created when profile is complete'
        AFTER customer_id,
    ADD KEY idx_partner_customer_rider (rider_id);
