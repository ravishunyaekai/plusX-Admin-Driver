-- Existing partner charger databases: station Add/Edit form fields.
-- Run once. Skip any column that already exists.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_station_form_fields.sql
--
-- Fields (frontend payload names):
--   operated_by, amenities, description, available_for,
--   parking_free (1=Yes free, 0=No paid), parking_fee_per_hour

ALTER TABLE partner_charging_stations
    ADD COLUMN operated_by VARCHAR(150) NULL DEFAULT NULL
        COMMENT 'Station operator display name'
        AFTER customer_revenue_share;

ALTER TABLE partner_charging_stations
    ADD COLUMN amenities TEXT NULL
        AFTER operated_by;

ALTER TABLE partner_charging_stations
    ADD COLUMN description TEXT NULL
        AFTER amenities;

ALTER TABLE partner_charging_stations
    ADD COLUMN available_for VARCHAR(40) NULL DEFAULT NULL
        COMMENT 'Open for all | Residents only'
        AFTER description;

ALTER TABLE partner_charging_stations
    ADD COLUMN parking_free TINYINT(1) NULL DEFAULT NULL
        COMMENT '1=Yes (free), 0=No (paid)'
        AFTER available_for;

ALTER TABLE partner_charging_stations
    ADD COLUMN parking_fee_per_hour DECIMAL(10, 2) NULL DEFAULT NULL
        COMMENT 'Required when parking_free = 0'
        AFTER parking_free;
