package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	mysqlDriver "github.com/go-sql-driver/mysql"

	"server/schema"
)

func TestMigrateAppliesPendingOnceAndKeepsData(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	if err := migrateDatabase(ctx, cfg, schema.Migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("apply baseline: %v", err)
	}

	raw := openMigrationTestDB(t, cfg)
	if _, err := raw.ExecContext(ctx, "INSERT INTO `user` (`created_at`, `name`) VALUES (1, 'alice')"); err != nil {
		t.Fatalf("insert user: %v", err)
	}

	migrations := append(append([]schema.Migration{}, schema.Migrations...), testMigration(
		2, "0002_user_note.sql", "ALTER TABLE `user` ADD COLUMN `note` VARCHAR(200) NULL COMMENT '备注'",
	))
	if err := migrateDatabase(ctx, cfg, migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("apply pending migration: %v", err)
	}
	if err := migrateDatabase(ctx, cfg, migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("second run: %v", err)
	}

	assertColumnExists(t, raw, "user", "note", true)
	var name string
	if err := raw.QueryRowContext(ctx, "SELECT `name` FROM `user` LIMIT 1").Scan(&name); err != nil {
		t.Fatalf("read user: %v", err)
	}
	if name != "alice" {
		t.Fatalf("user name = %q, want alice", name)
	}
	if got := countMigrationRecords(t, raw, migrationApplied); got != 2 {
		t.Fatalf("applied records = %d, want 2", got)
	}
}

func TestMigrateAdoptsDatabaseWithoutRecords(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	raw := openMigrationTestDB(t, cfg)
	if _, err := raw.ExecContext(ctx, schema.Migrations[0].SQL); err != nil {
		t.Fatalf("create legacy schema: %v", err)
	}
	if _, err := raw.ExecContext(ctx, "INSERT INTO `user` (`created_at`, `name`) VALUES (1, 'legacy')"); err != nil {
		t.Fatalf("insert legacy user: %v", err)
	}

	migrations := append(append([]schema.Migration{}, schema.Migrations...), testMigration(
		2, "0002_user_note.sql", "ALTER TABLE `user` ADD COLUMN `note` VARCHAR(200) NULL COMMENT '备注'",
	))
	if err := migrateDatabase(ctx, cfg, migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("adopt and upgrade: %v", err)
	}
	assertColumnExists(t, raw, "user", "note", true)
	var name string
	if err := raw.QueryRowContext(ctx, "SELECT `name` FROM `user` LIMIT 1").Scan(&name); err != nil {
		t.Fatalf("read user: %v", err)
	}
	if name != "legacy" {
		t.Fatalf("user name = %q, want legacy", name)
	}
	if got := countMigrationRecords(t, raw, migrationApplied); got != 2 {
		t.Fatalf("applied records = %d, want 2", got)
	}
}

func TestMigrateRejectsIncompleteLegacySchema(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	raw := openMigrationTestDB(t, cfg)
	if _, err := raw.ExecContext(ctx, "CREATE TABLE `user` (`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, PRIMARY KEY (`id`))"); err != nil {
		t.Fatalf("create incomplete legacy table: %v", err)
	}

	err := migrateDatabase(ctx, cfg, schema.Migrations, schema.BaselineTables())
	if err == nil {
		t.Fatal("expected incomplete legacy schema to be rejected")
	}
	if !strings.Contains(err.Error(), "user.name") {
		t.Fatalf("error should name the missing column, got: %v", err)
	}
	if got := countMigrationRecords(t, raw, migrationApplied); got != 0 {
		t.Fatalf("applied records = %d, want 0", got)
	}
}

func TestMigrateSerializesConcurrentStarts(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	migrations := append(append([]schema.Migration{}, schema.Migrations...), testMigration(
		2, "0002_probe.sql", "CREATE TABLE `migration_probe` (`id` INT NOT NULL, PRIMARY KEY (`id`))",
	))

	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			errs[index] = migrateDatabase(ctx, cfg, migrations, schema.BaselineTables())
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("concurrent start %d: %v", i, err)
		}
	}
	raw := openMigrationTestDB(t, cfg)
	if got := countMigrationRecords(t, raw, migrationApplied); got != 2 {
		t.Fatalf("applied records = %d, want 2", got)
	}
}

func TestMigrateStopsOnChecksumChange(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	if err := migrateDatabase(ctx, cfg, schema.Migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("apply baseline: %v", err)
	}
	changed := append([]schema.Migration{}, schema.Migrations...)
	changed[0].Checksum = strings.Repeat("0", 64)
	if err := migrateDatabase(ctx, cfg, changed, schema.BaselineTables()); err == nil || !strings.Contains(err.Error(), "changed after it was applied") {
		t.Fatalf("expected checksum mismatch, got %v", err)
	}
}

func TestMigrateLeavesFailedMigrationRunning(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	migrations := append(append([]schema.Migration{}, schema.Migrations...), testMigration(
		2, "0002_broken.sql", "ALTER TABLE `missing_table` ADD COLUMN `note` VARCHAR(200) NULL",
	))
	if err := migrateDatabase(ctx, cfg, migrations, schema.BaselineTables()); err == nil {
		t.Fatal("expected broken migration to fail")
	}
	raw := openMigrationTestDB(t, cfg)
	if got := countMigrationRecords(t, raw, migrationRunning); got != 1 {
		t.Fatalf("running records = %d, want 1", got)
	}
	if err := migrateDatabase(ctx, cfg, migrations, schema.BaselineTables()); err == nil || !strings.Contains(err.Error(), "did not finish last time") {
		t.Fatalf("expected unfinished migration to block startup, got %v", err)
	}
}

func TestMigrateIgnoresUnknownAppliedVersion(t *testing.T) {
	cfg := newMigrationTestDB(t)
	ctx := context.Background()
	if err := migrateDatabase(ctx, cfg, schema.Migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("apply baseline: %v", err)
	}
	raw := openMigrationTestDB(t, cfg)
	if _, err := raw.ExecContext(ctx,
		"INSERT INTO `_migration` (`version`, `name`, `checksum`, `status`, `applied_at`) VALUES (99, '0099_newer.sql', ?, ?, 1)",
		strings.Repeat("a", 64), migrationApplied,
	); err != nil {
		t.Fatalf("insert newer record: %v", err)
	}
	if err := migrateDatabase(ctx, cfg, schema.Migrations, schema.BaselineTables()); err != nil {
		t.Fatalf("older binary should start against newer applied schema: %v", err)
	}
}

func testMigration(version int64, name, sqlText string) schema.Migration {
	sum := sha256.Sum256([]byte(sqlText))
	return schema.Migration{
		Version:  version,
		Name:     name,
		SQL:      sqlText,
		Checksum: hex.EncodeToString(sum[:]),
	}
}

func newMigrationTestDB(t *testing.T) *mysqlDriver.Config {
	t.Helper()
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	base, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse test dsn: %v", err)
	}
	cfg := *base
	cfg.DBName = fmt.Sprintf("agentgo_migrate_%d", time.Now().UnixNano())
	t.Cleanup(func() { dropTestDatabase(t, base, cfg.DBName) })
	if err := ensureDatabase(&cfg); err != nil {
		t.Fatalf("create test database: %v", err)
	}
	return &cfg
}

func openMigrationTestDB(t *testing.T, cfg *mysqlDriver.Config) *sql.DB {
	t.Helper()
	rawCfg := *cfg
	rawCfg.MultiStatements = true
	raw, err := sql.Open("mysql", rawCfg.FormatDSN())
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	t.Cleanup(func() { _ = raw.Close() })
	if err := raw.Ping(); err != nil {
		t.Fatalf("ping test database: %v", err)
	}
	return raw
}

func assertColumnExists(t *testing.T, raw *sql.DB, table, column string, want bool) {
	t.Helper()
	var count int
	if err := raw.QueryRow(
		"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
		table, column,
	).Scan(&count); err != nil {
		t.Fatalf("inspect column %s.%s: %v", table, column, err)
	}
	if (count > 0) != want {
		t.Fatalf("column %s.%s exists = %v, want %v", table, column, count > 0, want)
	}
}

func countMigrationRecords(t *testing.T, raw *sql.DB, status string) int {
	t.Helper()
	var count int
	if err := raw.QueryRow("SELECT COUNT(*) FROM `_migration` WHERE `status` = ?", status).Scan(&count); err != nil {
		t.Fatalf("count %s records: %v", status, err)
	}
	return count
}
