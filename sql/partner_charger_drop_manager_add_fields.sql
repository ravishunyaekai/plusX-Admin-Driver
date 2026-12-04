-- Existing partner charger database (tables already created with manager columns).
-- Run once. Do not run on a database that already has invested_by / overstay_charge_per_min.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_charger_drop_manager_add_fields.sql

-- CSMS login is a client, not a station manager.
CREATE TABLE IF NOT EXISTS partner_charging_clients (
    id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
    client_id      VARCHAR(50)  NOT NULL COMMENT 'Business id e.g. CL-01',
    client_name    VARCHAR(150) NOT NULL,
    client_email   VARCHAR(150) NOT NULL COMMENT 'CSMS portal login',
    country_code   VARCHAR(10)  NOT NULL DEFAULT '+971',
    mobile_number  VARCHAR(20)  NOT NULL COMMENT 'Local number without country code',
    password       VARCHAR(255) NOT NULL COMMENT 'bcrypt hash',
    status         TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_client_id (client_id),
    UNIQUE KEY uq_partner_client_email (client_email),
    UNIQUE KEY uq_partner_client_mobile (mobile_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS partner_client_station_map (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
    client_id   VARCHAR(50)  NOT NULL,
    station_id  VARCHAR(50)  NOT NULL,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_client_station (client_id, station_id),
    KEY idx_pcsm_station (station_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Remove station manager login columns and add the station form fields.
ALTER TABLE partner_charging_stations
    DROP INDEX uq_partner_station_manager_email,
    DROP COLUMN manager_name,
    DROP COLUMN manager_email,
    DROP COLUMN manager_contact_no,
    DROP COLUMN manager_password,
    ADD COLUMN invested_by VARCHAR(40) NULL DEFAULT NULL COMMENT 'Client | PlusX Electric' AFTER longitude,
    ADD COLUMN invested_by_name VARCHAR(150) NULL DEFAULT NULL AFTER invested_by,
    ADD COLUMN remarks TEXT NULL AFTER invested_by_name,
    ADD COLUMN agreement_document VARCHAR(255) NULL DEFAULT NULL COMMENT 'Agreement PDF filename' AFTER remarks,
    ADD COLUMN plusx_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL AFTER agreement_document,
    ADD COLUMN customer_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL AFTER plusx_revenue_share;

-- New charger form fields.
ALTER TABLE partner_chargers
    ADD COLUMN overstay_charge_per_min DECIMAL(10, 4) NULL DEFAULT NULL COMMENT 'Required when charging_type = Paid' AFTER unit_price,
    ADD COLUMN overstay_starts_in DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Required when charging_type = Paid' AFTER overstay_charge_per_min,
    ADD COLUMN installed_by VARCHAR(150) NULL DEFAULT NULL AFTER installation_date,
    ADD COLUMN iot_type VARCHAR(40) NULL DEFAULT NULL COMMENT 'Occupancy Sensor | Metering Sensor' AFTER installed_by,
    ADD COLUMN iot_device_id VARCHAR(100) NULL DEFAULT NULL AFTER iot_type,
    ADD COLUMN iot_installation_date DATE NULL DEFAULT NULL AFTER iot_device_id,
    ADD COLUMN connection_type VARCHAR(20) NULL DEFAULT NULL COMMENT 'WiFi | Sim | Ethernet' AFTER iot_installation_date,
    ADD COLUMN wifi_id VARCHAR(100) NULL DEFAULT NULL AFTER connection_type,
    ADD COLUMN wifi_provider VARCHAR(100) NULL DEFAULT NULL AFTER wifi_id,
    ADD COLUMN mac_address VARCHAR(50) NULL DEFAULT NULL AFTER wifi_provider,
    MODIFY COLUMN charging_mode VARCHAR(20) NOT NULL DEFAULT 'Open' COMMENT 'Open | Userbase';
