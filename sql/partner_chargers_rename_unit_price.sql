-- Rename partner_chargers.unit_price_aed → unit_price
--
--   mysql -u USER -p DATABASE < sql/partner_chargers_rename_unit_price.sql

ALTER TABLE partner_chargers
    CHANGE COLUMN unit_price_aed unit_price DECIMAL(10, 4) NULL DEFAULT NULL
        COMMENT 'Required when charging_type = Paid';
