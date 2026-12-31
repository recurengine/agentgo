package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	mysqlDriver "github.com/go-sql-driver/mysql"

	"server/schema"
)

const (
	migrationTable       = "_migration"
	migrationLockTimeout = 60 * time.Second
	migrationRunning     = "running"
	migrationApplied     = "applied"
)

const createMigrationTable = "CREATE TABLE IF NOT EXISTS `_migration` (" +
	"`version` BIGINT UNSIGNED NOT NULL COMMENT '迁移版本号'," +
	"`name` VARCHAR(255) NOT NULL COMMENT '迁移文件名'," +
	"`checksum` CHAR(64) NOT NULL COMMENT '迁移文件 SHA-256 摘要'," +
	"`status` VARCHAR(16) NOT NULL COMMENT '执行状态：running=执行中，applied=已完成'," +
	"`applied_at` BIGINT NOT NULL DEFAULT 0 COMMENT '完成时间（Unix 毫秒时间戳；执行中为 0）'," +
	"PRIMARY KEY (`version`)" +
	") ENGINE=InnoDB COMMENT='服务端数据库迁移记录'"

type migrationRecord struct {
	version  int64
	name     string
	checksum string
	status   string
}

// migrateDatabase 在业务访问数据库前执行尚未完成的迁移。
// MySQL 的 DDL 不能回滚，因此执行前先登记 running；留下 running 记录的库不会被自动重试。
func migrateDatabase(ctx context.Context, cfg *mysqlDriver.Config, migrations []schema.Migration, baseline []schema.Table) error {
	if len(migrations) == 0 {
		return errors.New("migrate: no migrations")
	}
	if cfg.DBName == "" {
		return errors.New("migrate: database name is required")
	}

	migrationCfg := *cfg
	// 基线包含多条建表语句；普通迁移约定只写一条，避免一次变更在中途失败。
	migrationCfg.MultiStatements = true
	pool, err := sql.Open("mysql", migrationCfg.FormatDSN())
	if err != nil {
		return fmt.Errorf("migrate: open connection: %w", err)
	}
	defer pool.Close()

	conn, err := pool.Conn(ctx)
	if err != nil {
		return fmt.Errorf("migrate: get connection: %w", err)
	}
	defer conn.Close()

	locked, err := acquireMigrationLock(ctx, conn, cfg.DBName)
	if err != nil {
		return err
	}
	if !locked {
		return fmt.Errorf("migrate: timed out waiting for another server to finish database migrations in %q", cfg.DBName)
	}
	defer releaseMigrationLock(conn, cfg.DBName)

	if _, err := conn.ExecContext(ctx, createMigrationTable); err != nil {
		return fmt.Errorf("migrate: create %s: %w", migrationTable, err)
	}
	records, err := loadMigrationRecords(ctx, conn)
	if err != nil {
		return err
	}

	known := make(map[int64]schema.Migration, len(migrations))
	for _, migration := range migrations {
		known[migration.Version] = migration
	}
	applied := make(map[int64]bool, len(records))
	for _, record := range records {
		if record.status == migrationRunning {
			return fmt.Errorf(
				"migrate: migration %s (version %d) did not finish last time; inspect the database and its %s record before starting the server",
				record.name, record.version, migrationTable,
			)
		}
		if record.status != migrationApplied {
			return fmt.Errorf("migrate: migration %s (version %d) has unknown status %q", record.name, record.version, record.status)
		}
		applied[record.version] = true
		// 旧程序不认识新版本写入的记录，忽略即可，不做降级。
		migration, ok := known[record.version]
		if !ok {
			continue
		}
		if migration.Checksum != record.checksum {
			return fmt.Errorf(
				"migrate: migration %s was changed after it was applied (recorded checksum %s, current %s)",
				migration.Name, record.checksum, migration.Checksum,
			)
		}
	}

	baselineMigration := migrations[0]
	if !applied[baselineMigration.Version] {
		if err := adoptBaseline(ctx, conn, baselineMigration, baseline); err != nil {
			return err
		}
		applied[baselineMigration.Version] = true
	}

	for _, migration := range migrations {
		if applied[migration.Version] {
			continue
		}
		if err := applyMigration(ctx, conn, migration); err != nil {
			return err
		}
	}
	return nil
}

// adoptBaseline 用幂等基线补齐缺失的表，再确认基线要求的列和索引都在。
// 基线之前的结构差异不做自动猜测，由显式迁移负责。
func adoptBaseline(ctx context.Context, conn *sql.Conn, baseline schema.Migration, tables []schema.Table) error {
	if _, err := conn.ExecContext(ctx, baseline.SQL); err != nil {
		return fmt.Errorf("migrate: apply baseline %s: %w", baseline.Name, err)
	}
	actual, err := inspectSchema(ctx, conn)
	if err != nil {
		return err
	}
	missing := missingBaselineObjects(actual, tables)
	if len(missing) > 0 {
		return fmt.Errorf(
			"migrate: database does not match baseline %s (it predates migration records); missing %s; add an explicit migration or upgrade the database manually",
			baseline.Name, strings.Join(missing, ", "),
		)
	}
	if _, err := conn.ExecContext(ctx,
		"INSERT INTO `_migration` (`version`, `name`, `checksum`, `status`, `applied_at`) VALUES (?, ?, ?, ?, ?)",
		baseline.Version, baseline.Name, baseline.Checksum, migrationApplied, time.Now().UnixMilli(),
	); err != nil {
		return fmt.Errorf("migrate: record baseline %s: %w", baseline.Name, err)
	}
	return nil
}

func applyMigration(ctx context.Context, conn *sql.Conn, migration schema.Migration) error {
	if _, err := conn.ExecContext(ctx,
		"INSERT INTO `_migration` (`version`, `name`, `checksum`, `status`, `applied_at`) VALUES (?, ?, ?, ?, 0)",
		migration.Version, migration.Name, migration.Checksum, migrationRunning,
	); err != nil {
		return fmt.Errorf("migrate: record start of %s: %w", migration.Name, err)
	}
	if _, err := conn.ExecContext(ctx, migration.SQL); err != nil {
		return fmt.Errorf(
			"apply migration %s: %w (its %s record is left as running; inspect the database before retrying)",
			migration.Name, err, migrationTable,
		)
	}
	result, err := conn.ExecContext(ctx,
		"UPDATE `_migration` SET `status` = ?, `applied_at` = ? WHERE `version` = ? AND `status` = ?",
		migrationApplied, time.Now().UnixMilli(), migration.Version, migrationRunning,
	)
	if err != nil {
		return fmt.Errorf("migrate: record completion of %s: %w", migration.Name, err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("migrate: verify completion of %s: %w", migration.Name, err)
	}
	if rows != 1 {
		return fmt.Errorf("migrate: migration %s completed but its running record was not updated", migration.Name)
	}
	return nil
}

func loadMigrationRecords(ctx context.Context, conn *sql.Conn) ([]migrationRecord, error) {
	rows, err := conn.QueryContext(ctx, "SELECT `version`, `name`, `checksum`, `status` FROM `_migration` ORDER BY `version`")
	if err != nil {
		return nil, fmt.Errorf("migrate: read %s: %w", migrationTable, err)
	}
	defer rows.Close()

	var records []migrationRecord
	for rows.Next() {
		var record migrationRecord
		if err := rows.Scan(&record.version, &record.name, &record.checksum, &record.status); err != nil {
			return nil, fmt.Errorf("migrate: scan %s: %w", migrationTable, err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("migrate: read %s: %w", migrationTable, err)
	}
	return records, nil
}

type actualTable struct {
	columns map[string]bool
	indexes map[string]bool
}

func inspectSchema(ctx context.Context, conn *sql.Conn) (map[string]*actualTable, error) {
	actual := make(map[string]*actualTable)
	ensure := func(table string) *actualTable {
		if item, ok := actual[table]; ok {
			return item
		}
		item := &actualTable{columns: make(map[string]bool), indexes: make(map[string]bool)}
		actual[table] = item
		return item
	}

	columnRows, err := conn.QueryContext(ctx,
		"SELECT `table_name`, `column_name` FROM information_schema.columns WHERE `table_schema` = DATABASE()",
	)
	if err != nil {
		return nil, fmt.Errorf("migrate: inspect columns: %w", err)
	}
	for columnRows.Next() {
		var table, column string
		if err := columnRows.Scan(&table, &column); err != nil {
			columnRows.Close()
			return nil, fmt.Errorf("migrate: inspect columns: %w", err)
		}
		ensure(table).columns[column] = true
	}
	if err := columnRows.Err(); err != nil {
		columnRows.Close()
		return nil, fmt.Errorf("migrate: inspect columns: %w", err)
	}
	columnRows.Close()

	indexRows, err := conn.QueryContext(ctx,
		"SELECT `table_name`, `index_name` FROM information_schema.statistics WHERE `table_schema` = DATABASE()",
	)
	if err != nil {
		return nil, fmt.Errorf("migrate: inspect indexes: %w", err)
	}
	defer indexRows.Close()
	for indexRows.Next() {
		var table, index string
		if err := indexRows.Scan(&table, &index); err != nil {
			return nil, fmt.Errorf("migrate: inspect indexes: %w", err)
		}
		ensure(table).indexes[index] = true
	}
	if err := indexRows.Err(); err != nil {
		return nil, fmt.Errorf("migrate: inspect indexes: %w", err)
	}
	return actual, nil
}

func missingBaselineObjects(actual map[string]*actualTable, tables []schema.Table) []string {
	var missing []string
	for _, table := range tables {
		found, ok := actual[table.Name]
		if !ok {
			missing = append(missing, "table "+table.Name)
			continue
		}
		for _, column := range table.Columns {
			if !found.columns[column] {
				missing = append(missing, "column "+table.Name+"."+column)
			}
		}
		for _, index := range table.Indexes {
			if !found.indexes[index] {
				missing = append(missing, "index "+table.Name+"."+index)
			}
		}
	}
	return missing
}

func migrationLockName(database string) string {
	sum := sha256.Sum256([]byte("agentgo-server-migration:" + database))
	return "agentgo-migrate:" + hex.EncodeToString(sum[:16])
}

func acquireMigrationLock(ctx context.Context, conn *sql.Conn, database string) (bool, error) {
	var got sql.NullInt64
	if err := conn.QueryRowContext(ctx, "SELECT GET_LOCK(?, ?)", migrationLockName(database), int64(migrationLockTimeout/time.Second)).Scan(&got); err != nil {
		return false, fmt.Errorf("migrate: acquire lock: %w", err)
	}
	if !got.Valid {
		return false, errors.New("migrate: acquire lock failed")
	}
	return got.Int64 == 1, nil
}

func releaseMigrationLock(conn *sql.Conn, database string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var released sql.NullInt64
	_ = conn.QueryRowContext(ctx, "SELECT RELEASE_LOCK(?)", migrationLockName(database)).Scan(&released)
}
