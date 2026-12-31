package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	mysqlDriver "github.com/go-sql-driver/mysql"
	gormmysql "gorm.io/driver/mysql"
	"gorm.io/gorm"

	"server/schema"
)

// DB 是进程级数据库连接单例。
var DB *gorm.DB

// PoolConfig 限制进程级连接池的并发与连接寿命，避免耗尽 MySQL max_connections。
type PoolConfig struct {
	MaxOpenConns    int
	MaxIdleConns    int
	ConnMaxLifetime time.Duration
	ConnMaxIdleTime time.Duration
}

// DefaultPoolConfig 返回服务端默认连接池参数；部署方可通过环境变量覆盖。
func DefaultPoolConfig() PoolConfig {
	return PoolConfig{
		MaxOpenConns:    25,
		MaxIdleConns:    10,
		ConnMaxLifetime: 3 * time.Minute,
		ConnMaxIdleTime: time.Minute,
	}
}

func (p PoolConfig) validate() error {
	if p.MaxOpenConns <= 0 {
		return fmt.Errorf("max open connections must be positive")
	}
	if p.MaxIdleConns <= 0 {
		return fmt.Errorf("max idle connections must be positive")
	}
	if p.MaxIdleConns > p.MaxOpenConns {
		return fmt.Errorf("max idle connections must not exceed max open connections")
	}
	if p.ConnMaxLifetime <= 0 {
		return fmt.Errorf("connection max lifetime must be positive")
	}
	if p.ConnMaxIdleTime <= 0 {
		return fmt.Errorf("connection max idle time must be positive")
	}
	return nil
}

// OpenOptions 控制启动时是否自动建库并执行迁移。
type OpenOptions struct {
	// AutoMigrate 开启时自动创建缺失的数据库并执行未应用的迁移；关闭时不进行任何迁移检查或写入。
	AutoMigrate bool
}

// Open 打开 MySQL 连接；默认自动创建缺失的数据库并在启动前执行迁移，写入 DB 单例。
func Open(dsn string, pool PoolConfig) error {
	return OpenWithOptions(dsn, pool, OpenOptions{AutoMigrate: true})
}

// OpenWithOptions 按指定选项打开 MySQL 连接并写入 DB 单例。
func OpenWithOptions(dsn string, pool PoolConfig, options OpenOptions) error {
	if err := pool.validate(); err != nil {
		return fmt.Errorf("db pool: %w", err)
	}
	cfg, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		return fmt.Errorf("parse dsn: %w", err)
	}
	if cfg.DBName == "" {
		return fmt.Errorf("parse dsn: database name is required")
	}
	if options.AutoMigrate {
		if err := ensureDatabase(cfg); err != nil {
			return err
		}
		if err := migrateDatabase(context.Background(), cfg, schema.Migrations, schema.BaselineTables()); err != nil {
			return err
		}
	}

	conn, err := gorm.Open(gormmysql.Open(dsn), &gorm.Config{})
	if err != nil {
		return fmt.Errorf("open mysql: %w", err)
	}
	sqlDB, err := conn.DB()
	if err != nil {
		closeGorm(conn)
		return fmt.Errorf("get sql db: %w", err)
	}
	applyPool(sqlDB, pool)

	previous := DB
	DB = conn
	if previous != nil && previous != conn {
		closeGorm(previous)
	}
	return nil
}

// applyPool 把限制写入 database/sql 连接池；database/sql 的零值表示无限制，故必须先校验。
func applyPool(sqlDB *sql.DB, pool PoolConfig) {
	sqlDB.SetMaxOpenConns(pool.MaxOpenConns)
	sqlDB.SetMaxIdleConns(pool.MaxIdleConns)
	sqlDB.SetConnMaxLifetime(pool.ConnMaxLifetime)
	sqlDB.SetConnMaxIdleTime(pool.ConnMaxIdleTime)
}

// ensureDatabase 探测目标库；仅当错误为 unknown database (1049) 时创建，避免对权限或网络错误做掩盖。
func ensureDatabase(cfg *mysqlDriver.Config) error {
	probeCfg := *cfg
	probeCfg.MultiStatements = false
	probe, err := sql.Open("mysql", probeCfg.FormatDSN())
	if err != nil {
		return fmt.Errorf("connect mysql: %w", err)
	}
	defer probe.Close()

	pingErr := probe.PingContext(context.Background())
	if pingErr == nil {
		return nil
	}
	var mysqlErr *mysqlDriver.MySQLError
	if !errors.As(pingErr, &mysqlErr) || mysqlErr.Number != 1049 {
		return fmt.Errorf("connect mysql: %w", pingErr)
	}

	adminCfg := *cfg
	adminCfg.DBName = ""
	adminCfg.MultiStatements = false
	admin, err := sql.Open("mysql", adminCfg.FormatDSN())
	if err != nil {
		return fmt.Errorf("connect mysql: %w", err)
	}
	defer admin.Close()

	query := fmt.Sprintf(
		"CREATE DATABASE IF NOT EXISTS %s DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin",
		quoteIdentifier(cfg.DBName),
	)
	if _, err := admin.ExecContext(context.Background(), query); err != nil {
		return fmt.Errorf("create database %q: %w", cfg.DBName, err)
	}
	return nil
}

func closeGorm(conn *gorm.DB) {
	if sqlDB, err := conn.DB(); err == nil {
		_ = sqlDB.Close()
	}
}

func quoteIdentifier(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}

// MapNotFound 把 GORM 的 record-not-found 映射为调用方指定的领域错误。
func MapNotFound(err, mapped error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return mapped
	}
	return err
}
