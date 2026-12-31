package db

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	mysqlDriver "github.com/go-sql-driver/mysql"

	"server/schema"
)

func TestOpenCreatesDatabaseAndSchema(t *testing.T) {
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	base, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse test dsn: %v", err)
	}

	cfg := *base
	cfg.DBName = fmt.Sprintf("agentgo_open_%d", time.Now().UnixNano())
	target := cfg.FormatDSN()
	t.Cleanup(func() { dropTestDatabase(t, base, cfg.DBName) })

	pool := PoolConfig{
		MaxOpenConns:    7,
		MaxIdleConns:    3,
		ConnMaxLifetime: time.Minute,
		ConnMaxIdleTime: 30 * time.Second,
	}
	if err := Open(target, pool); err != nil {
		t.Fatalf("first open: %v", err)
	}
	sqlDB, err := DB.DB()
	if err != nil {
		t.Fatalf("get sql db: %v", err)
	}
	if got := sqlDB.Stats().MaxOpenConnections; got != pool.MaxOpenConns {
		t.Fatalf("MaxOpenConnections = %d, want %d", got, pool.MaxOpenConns)
	}
	assertTableCount(t, cfg.DBName, int64(len(schema.BaselineTables())+1))

	if err := Open(target, DefaultPoolConfig()); err != nil {
		t.Fatalf("second open: %v", err)
	}
	assertTableCount(t, cfg.DBName, int64(len(schema.BaselineTables())+1))
}

func TestOpenWithoutAutoMigrateLeavesEmptyDatabaseUntouched(t *testing.T) {
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	base, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse test dsn: %v", err)
	}
	cfg := *base
	cfg.DBName = fmt.Sprintf("agentgo_no_auto_%d", time.Now().UnixNano())
	t.Cleanup(func() { dropTestDatabase(t, base, cfg.DBName) })
	if err := ensureDatabase(&cfg); err != nil {
		t.Fatalf("create test database: %v", err)
	}

	if err := OpenWithOptions(cfg.FormatDSN(), DefaultPoolConfig(), OpenOptions{AutoMigrate: false}); err != nil {
		t.Fatalf("open without auto migrate: %v", err)
	}
	assertTableCount(t, cfg.DBName, 0)
}

func TestOpenWithoutAutoMigrateDoesNotCreateDatabase(t *testing.T) {
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	base, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse test dsn: %v", err)
	}
	cfg := *base
	cfg.DBName = fmt.Sprintf("agentgo_missing_%d", time.Now().UnixNano())
	t.Cleanup(func() { dropTestDatabase(t, base, cfg.DBName) })

	if err := OpenWithOptions(cfg.FormatDSN(), DefaultPoolConfig(), OpenOptions{AutoMigrate: false}); err == nil {
		t.Fatal("expected missing database to fail without auto migrate")
	}

	adminCfg := *base
	adminCfg.DBName = ""
	adminCfg.MultiStatements = false
	admin, err := sql.Open("mysql", adminCfg.FormatDSN())
	if err != nil {
		t.Fatalf("open admin connection: %v", err)
	}
	defer admin.Close()
	var count int
	if err := admin.QueryRow(
		"SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = ?", cfg.DBName,
	).Scan(&count); err != nil {
		t.Fatalf("check database existence: %v", err)
	}
	if count != 0 {
		t.Fatalf("database %q must not be created when auto migrate is disabled", cfg.DBName)
	}
}

func TestOpenRejectsMissingDatabaseName(t *testing.T) {
	if err := Open("", DefaultPoolConfig()); err == nil {
		t.Fatal("expected error for empty dsn")
	}
	if err := Open("root@tcp(127.0.0.1:1)/", DefaultPoolConfig()); err == nil {
		t.Fatal("expected error for dsn without database name")
	}
}

func TestOpenRejectsInvalidPool(t *testing.T) {
	invalid := []PoolConfig{
		{},
		{MaxOpenConns: 1, MaxIdleConns: 2, ConnMaxLifetime: time.Minute, ConnMaxIdleTime: time.Minute},
		{MaxOpenConns: 1, MaxIdleConns: 1, ConnMaxLifetime: 0, ConnMaxIdleTime: time.Minute},
		{MaxOpenConns: 1, MaxIdleConns: 1, ConnMaxLifetime: time.Minute, ConnMaxIdleTime: 0},
	}
	for _, pool := range invalid {
		if err := Open("root@tcp(127.0.0.1:1)/db", pool); err == nil {
			t.Fatalf("expected invalid pool to be rejected: %+v", pool)
		}
	}
}

func assertTableCount(t *testing.T, database string, want int64) {
	t.Helper()
	var count int64
	if err := DB.Raw("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = ?", database).
		Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != want {
		t.Fatalf("database %q has %d tables, want %d", database, count, want)
	}
}

func dropTestDatabase(t *testing.T, base *mysqlDriver.Config, name string) {
	t.Helper()
	cfg := *base
	cfg.DBName = ""
	cfg.MultiStatements = false
	conn, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		t.Logf("open mysql for cleanup: %v", err)
		return
	}
	defer conn.Close()
	if _, err := conn.ExecContext(context.Background(), "DROP DATABASE IF EXISTS "+quoteIdentifier(name)); err != nil {
		t.Logf("drop test database %q: %v", name, err)
	}
}
