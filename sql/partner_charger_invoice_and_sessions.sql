-- Partner Charger — monthly invoices + billable charging sessions (app / IoT completion)
-- Run on existing DBs that already have partner_charger_* core tables.

-- -----------------------------------------------------------------------------
-- Charging sessions (billable usage; booking_id prefix PCH — not portable PCB)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_charging_session (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    booking_id           VARCHAR(50)  NOT NULL COMMENT 'e.g. PCH0001',
    source_session_id    VARCHAR(50)  NULL DEFAULT NULL COMMENT 'IoT session_id (partner_charger_session_history)',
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
-- Monthly invoices (mirrors scan_charger_invoice shape + partner ids)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partner_charger_invoice (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    invoice_id           VARCHAR(20)  NOT NULL DEFAULT '' COMMENT 'Assigned after insert e.g. PINV0001',
    rider_id             VARCHAR(50)  NULL DEFAULT NULL,
    customer_id          VARCHAR(50)  NOT NULL,
    customer_name        VARCHAR(150) NOT NULL,
    customer_email       VARCHAR(150) NULL DEFAULT NULL,
    customer_address     TEXT         NULL,
    mobile_number        VARCHAR(20)  NOT NULL,
    station_id           VARCHAR(50)  NOT NULL,
    station_name         VARCHAR(150) NOT NULL,
    billing_month        VARCHAR(40)  NOT NULL COMMENT 'e.g. December - 2026',
    no_of_session        INT UNSIGNED NOT NULL DEFAULT 0,
    total_consumption    DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    kwh_allocation_per_month DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
    per_kwh_charge       DECIMAL(10, 4) NOT NULL DEFAULT 0.0000,
    energy_price_total   DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    over_time_min        INT UNSIGNED NOT NULL DEFAULT 0,
    extra_charge_per_min DECIMAL(10, 4) NOT NULL DEFAULT 0.0000,
    extra_charge_total   DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    subtotal             DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    vat                  DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    total_amount         DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
    invoice_status       TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1=Paid, 0=Pending',
    created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_partner_inv_invoice_id (invoice_id),
    UNIQUE KEY uq_partner_inv_customer_station_month (customer_id, station_id, billing_month),
    KEY idx_partner_inv_station (station_id),
    KEY idx_partner_inv_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;