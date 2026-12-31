// Package schema 提供服务端 MySQL 迁移脚本的嵌入资源。
//
// schema 目录下的 SQL 文件按编号顺序执行，是服务端表结构的唯一来源。
// 0001_init.sql 是起点，已发布后不可修改；之后的结构变更只追加新的迁移文件。
package schema

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io/fs"
	"regexp"
	"strconv"
	"strings"
)

//go:embed *.sql
var migrationFiles embed.FS

// Migration 是一次不可变的结构变更。
type Migration struct {
	// Version 是文件名中的顺序编号，从 1 开始连续递增。
	Version int64
	// Name 是迁移文件名。
	Name string
	// SQL 是迁移文件原文。
	SQL string
	// Checksum 是迁移文件原文的 SHA-256 十六进制摘要。
	Checksum string
}

// Migrations 是所有内嵌迁移，按 Version 升序排列。
var Migrations = loadMigrations()

var migrationNamePattern = regexp.MustCompile(`^([0-9]{4})_([a-z0-9_]+)\.sql$`)

func loadMigrations() []Migration {
	entries, err := fs.ReadDir(migrationFiles, ".")
	if err != nil {
		panic(fmt.Sprintf("read migrations: %v", err))
	}
	migrations := make([]Migration, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			panic(fmt.Sprintf("migrations: unexpected directory %q", entry.Name()))
		}
		match := migrationNamePattern.FindStringSubmatch(entry.Name())
		if match == nil {
			panic(fmt.Sprintf("migrations: invalid file name %q, want NNNN_description.sql", entry.Name()))
		}
		version, err := strconv.ParseInt(match[1], 10, 64)
		if err != nil {
			panic(fmt.Sprintf("migrations: invalid version in %q: %v", entry.Name(), err))
		}
		want := int64(len(migrations) + 1)
		if version != want {
			panic(fmt.Sprintf("migrations: %q has version %d, want %d (versions must be consecutive)", entry.Name(), version, want))
		}
		body, err := migrationFiles.ReadFile(entry.Name())
		if err != nil {
			panic(fmt.Sprintf("read migration %q: %v", entry.Name(), err))
		}
		sum := sha256.Sum256(body)
		migrations = append(migrations, Migration{
			Version:  version,
			Name:     entry.Name(),
			SQL:      string(body),
			Checksum: hex.EncodeToString(sum[:]),
		})
	}
	if len(migrations) == 0 {
		panic("migrations: no migration files embedded")
	}
	if migrations[0].Name != "0001_init.sql" {
		panic(fmt.Sprintf("migrations: first migration must be 0001_init.sql, got %q", migrations[0].Name))
	}
	return migrations
}

// Table 是基线要求存在的一张表及其列和索引，用于接管迁移前创建的数据库。
type Table struct {
	Name    string
	Columns []string
	Indexes []string
}

var (
	baselineTablePattern  = regexp.MustCompile("(?ms)^CREATE TABLE IF NOT EXISTS `([a-z_]+)` \\((.*?)\n\\) ENGINE=[^\\n]*;")
	baselineIndexPattern  = regexp.MustCompile("^(?:UNIQUE )?KEY `([a-z0-9_]+)`")
	baselinePrimaryPrefix = "PRIMARY KEY"
)

// BaselineTables 返回基线迁移要求存在的表、列和索引。
func BaselineTables() []Table {
	body := stripLineComments(Migrations[0].SQL)
	matches := baselineTablePattern.FindAllStringSubmatch(body, -1)
	tables := make([]Table, 0, len(matches))
	for _, match := range matches {
		table := Table{Name: match[1]}
		for _, line := range strings.Split(match[2], "\n") {
			trimmed := strings.TrimSpace(line)
			switch {
			case strings.HasPrefix(trimmed, "`"):
				if end := strings.Index(trimmed[1:], "`"); end >= 0 {
					table.Columns = append(table.Columns, trimmed[1:1+end])
				}
			case strings.HasPrefix(trimmed, baselinePrimaryPrefix):
				table.Indexes = append(table.Indexes, "PRIMARY")
			default:
				if index := baselineIndexPattern.FindStringSubmatch(trimmed); index != nil {
					table.Indexes = append(table.Indexes, index[1])
				}
			}
		}
		tables = append(tables, table)
	}
	return tables
}

// stripLineComments 去掉 `--` 行注释，避免文档说明中的关键字干扰解析。
func stripLineComments(sql string) string {
	var b strings.Builder
	for line := range strings.SplitSeq(sql, "\n") {
		if idx := strings.Index(line, "--"); idx >= 0 {
			line = line[:idx]
		}
		b.WriteString(line)
		b.WriteString("\n")
	}
	return b.String()
}
