/**
 * Idempotent schema update for partner clients and the new station/charger fields.
 * Usage: node scripts/applyPartnerClientSchema.js
 */
import db from '../config/db.js';

const columnExists = async (table, column) => {
    const [rows] = await db.execute(
        `SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
        [table, column]
    );
    return rows.length > 0;
};

const addColumn = async (table, column, definition) => {
    if (await columnExists(table, column)) return;
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`added ${table}.${column}`);
};

const run = async () => {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS partner_charging_clients (
            id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
            client_id      VARCHAR(50)  NOT NULL,
            client_name    VARCHAR(150) NOT NULL,
            client_email   VARCHAR(150) NOT NULL,
            country_code   VARCHAR(10)  NOT NULL DEFAULT '+971',
            mobile_number  VARCHAR(20)  NOT NULL,
            password       VARCHAR(255) NOT NULL,
            status         TINYINT(1)   NOT NULL DEFAULT 1,
            created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            UNIQUE KEY uq_partner_client_id (client_id),
            UNIQUE KEY uq_partner_client_email (client_email),
            UNIQUE KEY uq_partner_client_mobile (mobile_number)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS partner_client_station_map (
            id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
            client_id   VARCHAR(50)  NOT NULL,
            station_id  VARCHAR(50)  NOT NULL,
            created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            UNIQUE KEY uq_partner_client_station (client_id, station_id),
            KEY idx_pcsm_station (station_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await db.execute(`
        ALTER TABLE partner_charging_stations
            MODIFY COLUMN manager_name VARCHAR(150) NULL,
            MODIFY COLUMN manager_email VARCHAR(150) NULL,
            MODIFY COLUMN manager_contact_no VARCHAR(30) NULL,
            MODIFY COLUMN manager_password VARCHAR(255) NULL
    `);
    await db.execute(`
        UPDATE partner_charging_stations
        SET manager_email = NULL
        WHERE manager_email IS NOT NULL AND TRIM(manager_email) = ''
    `);

    await addColumn('partner_charging_stations', 'invested_by', "VARCHAR(40) NULL DEFAULT NULL COMMENT 'Client | PlusX Electric'");
    await addColumn('partner_charging_stations', 'invested_by_name', 'VARCHAR(150) NULL DEFAULT NULL');
    await addColumn('partner_charging_stations', 'remarks', 'TEXT NULL');
    await addColumn('partner_charging_stations', 'agreement_document', 'VARCHAR(255) NULL DEFAULT NULL');
    await addColumn('partner_charging_stations', 'plusx_revenue_share', 'DECIMAL(10, 2) NULL DEFAULT NULL');
    await addColumn('partner_charging_stations', 'customer_revenue_share', 'DECIMAL(10, 2) NULL DEFAULT NULL');
    await addColumn('partner_charging_stations', 'show_on_public_list', "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1=Yes, 0=No'");
    await addColumn('partner_charging_stations', 'cover_image', 'VARCHAR(255) NULL DEFAULT NULL');

    await db.execute(`
        CREATE TABLE IF NOT EXISTS partner_charging_station_gallery (
            id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
            station_id  VARCHAR(50)  NOT NULL,
            image_name  VARCHAR(255) NOT NULL,
            created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            KEY idx_partner_station_gallery_station (station_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await addColumn('partner_chargers', 'overstay_charge_per_min', 'DECIMAL(10, 4) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'overstay_starts_in', 'DECIMAL(10, 2) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'time_limit', "DECIMAL(10, 2) NULL DEFAULT NULL COMMENT 'Free charger session time limit in minutes; charging stops when reached'");
    await addColumn('partner_chargers', 'kw_limit', "DECIMAL(10, 3) NULL DEFAULT NULL COMMENT 'Free charger session energy limit in kWh; charging stops when reached'");
    await addColumn('partner_chargers', 'iot_type', 'VARCHAR(40) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'iot_device_id', 'VARCHAR(100) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'iot_installation_date', 'DATE NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'connection_type', "VARCHAR(20) NULL DEFAULT NULL COMMENT 'WiFi | Sim | Ethernet'");
    await addColumn('partner_chargers', 'wifi_id', 'VARCHAR(100) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'wifi_provider', 'VARCHAR(100) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'mac_address', 'VARCHAR(50) NULL DEFAULT NULL');
    await addColumn('partner_chargers', 'installed_by', 'VARCHAR(150) NULL DEFAULT NULL');

    const [managers] = await db.execute(`
        SELECT station_id, manager_name, manager_email, country_code, manager_contact_no, manager_password
        FROM partner_charging_stations
        WHERE status = 1
          AND manager_email IS NOT NULL
          AND TRIM(manager_email) <> ''
          AND manager_password IS NOT NULL
          AND TRIM(manager_password) <> ''
    `);

    for (const row of managers) {
        const email = String(row.manager_email).trim();
        const [existing] = await db.execute(
            `SELECT client_id FROM partner_charging_clients WHERE client_email = ? LIMIT 1`,
            [email]
        );
        let clientId = existing[0]?.client_id;
        if (!clientId) {
            const [maxRows] = await db.execute(
                `SELECT MAX(CAST(SUBSTRING(client_id, 4) AS UNSIGNED)) AS max_num
                 FROM partner_charging_clients WHERE client_id REGEXP '^CL-[0-9]+$'`
            );
            const next = (Number(maxRows[0]?.max_num) || 0) + 1;
            clientId = `CL-${String(next).padStart(2, '0')}`;
            const mobile = String(row.manager_contact_no || '').trim() || `m${row.station_id}`.slice(0, 20);
            try {
                await db.execute(
                    `INSERT INTO partner_charging_clients
                        (client_id, client_name, client_email, country_code, mobile_number, password, status)
                     VALUES (?, ?, ?, ?, ?, ?, 1)`,
                    [
                        clientId,
                        row.manager_name || email,
                        email,
                        row.country_code || '+971',
                        mobile,
                        row.manager_password,
                    ]
                );
                console.log(`migrated manager ${email} -> ${clientId}`);
            } catch (error) {
                console.error(`skip manager ${email}:`, error.message);
                continue;
            }
        }
        await db.execute(
            `INSERT IGNORE INTO partner_client_station_map (client_id, station_id) VALUES (?, ?)`,
            [clientId, row.station_id]
        );
    }

    console.log('partner client schema applied');
    process.exit(0);
};

run().catch((error) => {
    console.error(error);
    process.exit(1);
});
