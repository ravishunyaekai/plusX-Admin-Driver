-- Partner chargers: client login (replaces per-station manager login) and new station/charger fields.
-- Client tables are safe to re-run. Run the ALTER statements once on a database that does not already have the columns.
-- This environment already has the columns (applied by scripts/applyPartnerClientSchema.js).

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

-- Station manager login moved to partner_charging_clients. These columns stay for old rows.
ALTER TABLE partner_charging_stations
    MODIFY COLUMN manager_name VARCHAR(150) NULL,
    MODIFY COLUMN manager_email VARCHAR(150) NULL,
    MODIFY COLUMN manager_contact_no VARCHAR(30) NULL,
    MODIFY COLUMN manager_password VARCHAR(255) NULL;

ALTER TABLE partner_charging_stations
    ADD COLUMN invested_by VARCHAR(40) NULL DEFAULT NULL COMMENT 'Client | PlusX Electric',
    ADD COLUMN invested_by_name VARCHAR(150) NULL DEFAULT NULL,
    ADD COLUMN remarks TEXT NULL,
    ADD COLUMN agreement_document VARCHAR(255) NULL DEFAULT NULL,
    ADD COLUMN plusx_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL,
    ADD COLUMN customer_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL;

ALTER TABLE partner_chargers
    ADD COLUMN overstay_charge_per_min DECIMAL(10, 4) NULL DEFAULT NULL,
    ADD COLUMN overstay_starts_in DECIMAL(10, 2) NULL DEFAULT NULL,
    ADD COLUMN iot_type VARCHAR(40) NULL DEFAULT NULL COMMENT 'Occupancy Sensor | Metering Sensor',
    ADD COLUMN iot_device_id VARCHAR(100) NULL DEFAULT NULL,
    ADD COLUMN iot_installation_date DATE NULL DEFAULT NULL,
    ADD COLUMN connection_type VARCHAR(20) NULL DEFAULT NULL COMMENT 'WiFi | Sim | Ethernet',
    ADD COLUMN wifi_id VARCHAR(100) NULL DEFAULT NULL,
    ADD COLUMN wifi_provider VARCHAR(100) NULL DEFAULT NULL,
    ADD COLUMN mac_address VARCHAR(50) NULL DEFAULT NULL,
    ADD COLUMN installed_by VARCHAR(150) NULL DEFAULT NULL;
