-- Existing partner charger databases: cover image + gallery for partner stations.
-- Run once. Skip a statement if that column or table already exists.
--
--   mysql -u USER -p DATABASE_NAME < sql/partner_station_cover_gallery.sql

ALTER TABLE partner_charging_stations
    ADD COLUMN cover_image VARCHAR(255) NULL DEFAULT NULL COMMENT 'Cover image filename'
        AFTER agreement_document;

CREATE TABLE IF NOT EXISTS partner_charging_station_gallery (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
    station_id  VARCHAR(50)  NOT NULL,
    image_name  VARCHAR(255) NOT NULL,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_partner_station_gallery_station (station_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
