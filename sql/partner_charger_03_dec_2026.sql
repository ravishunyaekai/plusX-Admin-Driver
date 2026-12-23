-- =============================================================================
-- Partner Chargers module — ALL CREATE TABLES
-- File: partner_charger_03_dec_2026.sql
-- =============================================================================
-- Fresh install / LIVE. No seed data.
-- Admin menu: run sql/admin_user_module_access.sql (partner_chargers) after deploy.
--
-- Usage:
--   mysql -u USER -p DATABASE_NAME < sql/partner_charger_03_dec_2026.sql
--
-- Tables (12):
--   partner_charging_stations
--   partner_charging_station_gallery
--   partner_charging_clients
--   partner_client_station_map
--   partner_chargers
--   partner_charger_customers
--   partner_customer_charger_map
--   partner_customer_vehicles
--   partner_charger_session_history
--   partner_charger_data_history
--   partner_charger_charging_session
--   partner_charger_invoice
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Stations
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charging_stations (
    id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
    station_id         VARCHAR(50)  NOT NULL COMMENT 'Business id e.g. PLX-STA-001',
    station_name       VARCHAR(150) NOT NULL,
    station_type       VARCHAR(40)  NOT NULL COMMENT 'Public Station | Private Stations',
    emirates           VARCHAR(100) NOT NULL,
    address            TEXT         NOT NULL,
    latitude           DECIMAL(10, 6) NOT NULL,
    longitude          DECIMAL(10, 6) NOT NULL,
    invested_by        VARCHAR(40)  NULL DEFAULT NULL COMMENT 'Client | PlusX Electric',
    invested_by_name   VARCHAR(150) NULL DEFAULT NULL,
    remarks            TEXT         NULL,
    agreement_document VARCHAR(255) NULL DEFAULT NULL COMMENT 'Agreement PDF filename',
    cover_image        VARCHAR(255) NULL DEFAULT NULL COMMENT 'Cover image filename',
    plusx_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL,
    customer_revenue_share DECIMAL(10, 2) NULL DEFAULT NULL,
    operated_by        VARCHAR(150) NULL DEFAULT NULL COMMENT 'Station operator display name',
    amenities          TEXT         NULL,
    description        TEXT         NULL,
    available_for      VARCHAR(40)  NULL DEFAULT NULL COMMENT 'Open for all | Residents only',
    parking_free       TINYINT(1)   NULL DEFAULT NULL COMMENT '1=Yes (free), 0=No (paid)',
    parking_fee_per_hour DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Required when parking_free = 0',
    country_code       VARCHAR(10)  NOT NULL DEFAULT '+971',
    operating_hours    TEXT         NOT NULL COMMENT 'JSON: always_open + schedule { monday: { open, close, closed }, ... }',
    station_status     VARCHAR(40)  NOT NULL DEFAULT 'Active' COMMENT 'Active | Inactive | Under Maintenance',
    show_on_public_list TINYINT(1)  NOT NULL DEFAULT 0 COMMENT '1=Yes, 0=No — Show on Public Charging Station List',
    status             TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_station_id (station_id),
    KEY idx_partner_station_emirates (emirates),
    KEY idx_partner_station_status (station_status),
    KEY idx_partner_station_type (station_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS partner_charging_station_gallery (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
    station_id  VARCHAR(50)  NOT NULL,
    image_name  VARCHAR(255) NOT NULL,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_partner_station_gallery_station (station_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- CSMS clients (email + password). One client can be assigned many stations.
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- Chargers
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_chargers (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    charger_id           VARCHAR(50)  NOT NULL COMMENT 'Business id e.g. PLX-CHG-1001',
    station_id           VARCHAR(50)  NOT NULL,
    rated_power_kw       DECIMAL(8, 2) NOT NULL,
    charging_type        VARCHAR(10)  NOT NULL DEFAULT 'Free' COMMENT 'Free | Paid',
    unit_price           DECIMAL(10, 4) NULL DEFAULT NULL COMMENT 'Required when charging_type = Paid',
    time_limit           DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Free charger session time limit in minutes; charging stops when reached',
    kw_limit             DECIMAL(10, 3) NULL DEFAULT NULL COMMENT 'Free charger session energy limit in kWh; charging stops when reached',
    overstay_charge_per_min DECIMAL(10, 4) NULL DEFAULT NULL COMMENT 'Required for Free and Paid chargers',
    overstay_starts_in   DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Minutes before overstay billing starts; required for Free and Paid',
    latitude             DECIMAL(10, 6) NULL DEFAULT NULL COMMENT 'Exact charger latitude',
    longitude            DECIMAL(10, 6) NULL DEFAULT NULL COMMENT 'Exact charger longitude',
    charging_mode        VARCHAR(20)  NOT NULL DEFAULT 'auto' COMMENT 'auto (Open) | manual (User-Based)',
    manufacturer         VARCHAR(150) NOT NULL,
    model                VARCHAR(150) NOT NULL,
    serial_number        VARCHAR(100) NOT NULL,
    charger_type         VARCHAR(10)  NOT NULL COMMENT 'AC | DC',
    connector_type       VARCHAR(50)  NOT NULL COMMENT 'Type 2, CCS2, CHAdeMO, GB/T, Type 1, NACS, …',
    connector_count      TINYINT UNSIGNED NOT NULL DEFAULT 1,
    input_supply         VARCHAR(80)  NOT NULL,
    max_output_voltage_v DECIMAL(8, 2) NOT NULL,
    installation_date    DATE         NOT NULL,
    installed_by         VARCHAR(150) NULL DEFAULT NULL,
    iot_type             VARCHAR(40)  NULL DEFAULT NULL COMMENT 'Occupancy Sensor | Metering Sensor',
    iot_device_id        VARCHAR(100) NULL DEFAULT NULL,
    iot_installation_date DATE        NULL DEFAULT NULL,
    connection_type      VARCHAR(20)  NULL DEFAULT NULL COMMENT 'WiFi | Sim | Ethernet',
    wifi_id              VARCHAR(100) NULL DEFAULT NULL,
    wifi_provider        VARCHAR(100) NULL DEFAULT NULL,
    mac_address          VARCHAR(50)  NULL DEFAULT NULL,
    charger_status       VARCHAR(40)  NOT NULL DEFAULT 'Available'
        COMMENT 'Active | Pending Connection | Available | Charging | Faulty | Inactive',
    online               VARCHAR(50)  NULL DEFAULT NULL COMMENT '[IoT] Device heartbeat / connectivity token',
    sim_iccid            VARCHAR(30)  NULL DEFAULT NULL COMMENT 'Used when connection_type = Sim',
    imei                 VARCHAR(20)  NULL DEFAULT NULL COMMENT 'Used when connection_type = Sim',
    status               TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_charger_id (charger_id),
    KEY idx_partner_chargers_station (station_id),
    KEY idx_partner_chargers_charger_status (charger_status),
    KEY idx_partner_chargers_charging_type (charging_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Customers + charger map + vehicles
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_customers (
    id                         INT UNSIGNED NOT NULL AUTO_INCREMENT,
    customer_id                VARCHAR(50)  NOT NULL COMMENT 'Business id e.g. PCU-001',
    rider_id                   VARCHAR(50)  NULL DEFAULT NULL COMMENT 'App rider when profile is complete',
    customer_name              VARCHAR(150) NOT NULL,
    country_code               VARCHAR(10)  NOT NULL DEFAULT '+971',
    mobile_number              VARCHAR(20)  NOT NULL,
    email                      VARCHAR(150) NULL DEFAULT NULL,
    emirates                   VARCHAR(100) NULL DEFAULT NULL,
    address                    TEXT         NULL,
    station_id                 VARCHAR(50)  NOT NULL,
    monthly_session_allocation INT UNSIGNED NOT NULL DEFAULT 0,
    allocated_time_minutes     INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Allocated time in minutes per month',
    kwh_allocation_per_month   DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
    session_time_limit         INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Per session time limit in minutes',
    session_kwh_limit          DECIMAL(10, 3) NOT NULL DEFAULT 0.000 COMMENT 'Per session kWh limit',
    extra_charge_per_min_aed   DECIMAL(10, 4) NOT NULL DEFAULT 0.0000 COMMENT 'AED per minute over allocated time',
    status                     TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1=active row, 0=soft deleted',
    created_at                 DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                 DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_customer_id (customer_id),
    UNIQUE KEY uq_partner_customer_mobile (mobile_number),
    KEY idx_partner_customer_station (station_id),
    KEY idx_partner_customer_email (email),
    KEY idx_partner_customer_rider (rider_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS partner_customer_charger_map (
    id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
    customer_id  VARCHAR(50)  NOT NULL,
    charger_id   VARCHAR(50)  NOT NULL,
    created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_customer_charger (customer_id, charger_id),
    KEY idx_pccm_charger (charger_id),
    KEY idx_pccm_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS partner_customer_vehicles (
    id                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
    customer_id           VARCHAR(50)  NOT NULL,
    vehicle_id            VARCHAR(50)  NULL DEFAULT NULL COMMENT 'Optional business id e.g. PVH-001',
    vehicle_type          VARCHAR(80)  NOT NULL,
    vehicle_make          VARCHAR(100) NOT NULL,
    vehicle_model         VARCHAR(100) NOT NULL,
    vehicle_specification VARCHAR(20)  NOT NULL COMMENT 'GCC | Non-GCC',
    vehicle_emirates      VARCHAR(100) NOT NULL,
    vehicle_code          VARCHAR(30)  NOT NULL,
    vehicle_number        VARCHAR(30)  NOT NULL,
    default_vehicle       TINYINT(1)   NOT NULL DEFAULT 0,
    status                TINYINT(1)   NOT NULL DEFAULT 1,
    created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_pcv_customer (customer_id),
    KEY idx_pcv_vehicle_id (vehicle_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- IoT — session events
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_session_history (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    session_id           VARCHAR(50)  NOT NULL COMMENT '[IoT] Session counter e.g. 1, 2, 3',
    charger_id           VARCHAR(50)  NOT NULL COMMENT '[IoT] Must match partner_chargers.charger_id',
    connector_id         TINYINT      NOT NULL DEFAULT 1 COMMENT '[IoT] Connector index',
    error_code           VARCHAR(255) NULL DEFAULT NULL COMMENT '[IoT] Human-readable fault; NULL when OK',
    status               VARCHAR(40)  NOT NULL COMMENT '[IoT] e.g. charging, completed, failed, fault',
    created_at           DATETIME     NOT NULL COMMENT '[IoT] Event time',
    PRIMARY KEY (id),
    KEY idx_pcsesh_charger_session_time (charger_id, session_id, created_at),
    KEY idx_pcsesh_charger_time (charger_id, created_at),
    KEY idx_pcsesh_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
COMMENT='IoT session events';

-- -----------------------------------------------------------------------------
-- IoT — meter samples
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_data_history (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    charger_id           VARCHAR(50)  NOT NULL COMMENT '[IoT] Must match partner_chargers.charger_id',
    connector_id         TINYINT      NOT NULL DEFAULT 1 COMMENT '[IoT] Connector index',
    energy               DECIMAL(12, 4) NULL DEFAULT NULL COMMENT '[IoT] kWh',
    power                DECIMAL(10, 3) NULL DEFAULT NULL COMMENT '[IoT] kW',
    voltage              DECIMAL(8, 2)  NULL DEFAULT NULL COMMENT '[IoT] V',
    current              DECIMAL(8, 2)  NULL DEFAULT NULL COMMENT '[IoT] A',
    temperature          DECIMAL(6, 2)  NULL DEFAULT NULL COMMENT '[IoT] °C',
    created_at           DATETIME     NOT NULL COMMENT '[IoT] Sample time',
    PRIMARY KEY (id),
    KEY idx_pcdh_charger_time (charger_id, created_at),
    KEY idx_pcdh_charger_connector_time (charger_id, connector_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
COMMENT='IoT meter samples';

-- -----------------------------------------------------------------------------
-- Billable charging sessions (booking id prefix PCH — not portable PCB)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_charging_session (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    booking_id           VARCHAR(50)  NOT NULL COMMENT 'e.g. PCH0001',
    source_session_id    VARCHAR(50)  NULL DEFAULT NULL COMMENT 'IoT session_id from partner_charger_session_history',
    rider_id             VARCHAR(50)  NOT NULL,
    customer_id          VARCHAR(50)  NOT NULL,
    charger_id           VARCHAR(50)  NOT NULL,
    connector_id         TINYINT UNSIGNED NOT NULL DEFAULT 1,
    total_consumption    DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    total_duration       INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'minutes',
    extra_minutes        INT UNSIGNED NOT NULL DEFAULT 0,
    start_time           DATETIME NULL DEFAULT NULL,
    end_time             DATETIME NULL DEFAULT NULL,
    start_kwh            DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    end_kwh              DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    customer_data        JSON NULL DEFAULT NULL COMMENT 'snapshot: limits, charging_type, unit_price, station',
    energy_amount        DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    extra_amount         DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    subtotal             DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    status               VARCHAR(5)   NOT NULL DEFAULT 'S' COMMENT 'S=started, C=completed, F=failed',
    created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_pccs_booking_id (booking_id),
    UNIQUE KEY uq_pccs_charger_source_session (charger_id, source_session_id),
    KEY idx_pccs_rider_status (rider_id, status),
    KEY idx_pccs_charger_connector_status (charger_id, connector_id, status),
    KEY idx_pccs_rider_created (rider_id, created_at),
    KEY idx_pccs_customer_month (customer_id, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------------------------------
-- Monthly customer invoices
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_invoice (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    invoice_id           VARCHAR(50)  NOT NULL,
    rider_id             VARCHAR(50)  NULL DEFAULT NULL,
    customer_id          VARCHAR(50)  NOT NULL,
    booking_id           VARCHAR(50)  NULL DEFAULT NULL COMMENT 'Monthly: MBILL-{customer_id}-{YYYYMM}',
    customer_name        VARCHAR(150) NULL DEFAULT NULL,
    customer_email       VARCHAR(150) NULL DEFAULT NULL,
    customer_address     TEXT         NULL,
    mobile_number        VARCHAR(20)  NULL DEFAULT NULL,
    station_id           VARCHAR(50)  NULL DEFAULT NULL,
    station_name         VARCHAR(150) NULL DEFAULT NULL,
    billing_month        VARCHAR(40)  NULL DEFAULT NULL COMMENT 'e.g. December - 2026',
    no_of_session        INT UNSIGNED NOT NULL DEFAULT 0,
    charger_id           VARCHAR(50)  NULL DEFAULT NULL,
    connector_id         TINYINT UNSIGNED NULL DEFAULT NULL,
    charging_type        VARCHAR(10)  NOT NULL DEFAULT 'Free',
    unit_price           DECIMAL(10, 4) NULL DEFAULT NULL COMMENT 'Snapshot AED/kWh (Paid chargers)',
    total_consumption    DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    kwh_allocated        DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
    energy_amount        DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    over_time_min        INT UNSIGNED NOT NULL DEFAULT 0,
    extra_charge_per_min DECIMAL(10, 4) NOT NULL DEFAULT 0.0000,
    extra_charge_total   DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    subtotal             DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    vat                  DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    total_amount         DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    invoice_status       TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '0=Pending, 1=Paid',
    payment_intent_id    VARCHAR(255) NULL DEFAULT NULL,
    created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_pci_invoice_id (invoice_id),
    UNIQUE KEY uq_partner_inv_customer_station_month (customer_id, station_id, billing_month),
    KEY idx_pci_rider (rider_id),
    KEY idx_pci_booking (booking_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;