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

-- For a database that already has the old station manager columns, run:
--   sql/partner_charger_drop_manager_add_fields.sql
