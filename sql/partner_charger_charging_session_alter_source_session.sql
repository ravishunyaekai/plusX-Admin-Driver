-- If partner_charger_charging_session already exists without source_session_id:
ALTER TABLE partner_charger_charging_session
    ADD COLUMN source_session_id VARCHAR(50) NULL DEFAULT NULL
        COMMENT 'IoT session_id from partner_charger_session_history'
        AFTER booking_id;

ALTER TABLE partner_charger_charging_session
    ADD UNIQUE KEY uq_pccs_charger_source_session (charger_id, source_session_id);

ALTER TABLE partner_charger_charging_session
    ADD KEY idx_pccs_customer_month (customer_id, status, created_at);