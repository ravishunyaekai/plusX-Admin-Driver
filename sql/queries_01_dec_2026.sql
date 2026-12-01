-- Partner charger customer: link the app rider created when name, mobile, email, and emirates are filled.
-- Run on live before using partner customer add/edit that stores rider_id.

ALTER TABLE `plusx-node`.`partner_charger_customers`
    ADD COLUMN `rider_id` VARCHAR(50) NULL DEFAULT NULL
        COMMENT 'App login rider created when profile is complete'
        AFTER `customer_id`,
    ADD KEY `idx_partner_customer_rider` (`rider_id`);
