package schema

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"testing"
)

var expectedTables = []string{
	"user",
	"user_identity",
	"login_session",
	"access_token",
	"computer",
	"mobile_pairing",
	"mobile_login_credential",
}

// 无 id 的表：时间字段紧跟在主键列之后。
var primaryKeyColumns = map[string]int{
	"user_identity":           2, // provider, provider_user_id
	"login_session":           1, // session_hash
	"access_token":            1, // token_hash
	"mobile_login_credential": 1, // credential_hash
}

var (
	tablePattern  = regexp.MustCompile("(?ms)^CREATE TABLE IF NOT EXISTS `([a-z_]+)` \\((.*?)\\n\\) ENGINE=[^\\n]*COMMENT='([^']*)';")
	columnPattern = regexp.MustCompile("(?m)^  `([a-z_]+)`(.*)$")
)

func baselineSQL() string { return Migrations[0].SQL }

func TestBaselineIsIdempotentAndComplete(t *testing.T) {
	body := stripLineComments(baselineSQL())
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	if len(matches) != len(expectedTables) {
		t.Fatalf("schema has %d CREATE TABLE IF NOT EXISTS statements, want %d", len(matches), len(expectedTables))
	}
	if got := strings.Count(body, "CREATE TABLE"); got != len(expectedTables) {
		t.Fatalf("schema has %d CREATE TABLE statements, want %d (all must use IF NOT EXISTS)", got, len(expectedTables))
	}

	found := make(map[string]bool, len(matches))
	for _, match := range matches {
		found[match[1]] = true
	}
	for _, table := range expectedTables {
		if !found[table] {
			t.Errorf("missing table: %s", table)
		}
	}

	upper := strings.ToUpper(body)
	for _, forbidden := range []string{"ALTER TABLE", "DROP TABLE", "TRUNCATE", "INSERT INTO", "DELETE FROM", "CREATE DATABASE"} {
		if strings.Contains(upper, forbidden) {
			t.Errorf("schema must not contain %q", forbidden)
		}
	}
}

func TestMobileTablesStoreNoPairingKeys(t *testing.T) {
	body := stripLineComments(baselineSQL())
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	for _, match := range matches {
		if match[1] != "computer" && match[1] != "mobile_pairing" {
			continue
		}
		if strings.Contains(match[2], "public_key") {
			t.Errorf("table %s must not store pairing keys", match[1])
		}
	}
}

func TestSchemaHasCommentsAndTimestampOrder(t *testing.T) {
	body := stripLineComments(baselineSQL())
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	if len(matches) != len(expectedTables) {
		t.Fatalf("schema has %d tables, want %d", len(matches), len(expectedTables))
	}

	for _, match := range matches {
		table, columnsBody, tableComment := match[1], match[2], match[3]
		if strings.TrimSpace(tableComment) == "" {
			t.Errorf("table %s: missing table comment", table)
		}

		columns := columnPattern.FindAllStringSubmatch(columnsBody, -1)
		names := make([]string, 0, len(columns))
		for _, column := range columns {
			names = append(names, column[1])
			if !strings.Contains(column[2], "COMMENT '") {
				t.Errorf("table %s column %s: missing column comment", table, column[1])
			}
		}
		assertTimestampOrder(t, table, names)
	}
}

func assertTimestampOrder(t *testing.T, table string, columns []string) {
	t.Helper()
	var timestamps []string
	for _, name := range columns {
		if name == "created_at" || name == "updated_at" {
			timestamps = append(timestamps, name)
		}
	}
	if len(timestamps) == 0 {
		return
	}
	if len(timestamps) == 2 && timestamps[0] != "created_at" {
		t.Errorf("table %s: created_at must precede updated_at", table)
	}

	base := 1
	if len(columns) == 0 || columns[0] != "id" {
		base = primaryKeyColumns[table]
	}
	for i, name := range timestamps {
		if base+i >= len(columns) || columns[base+i] != name {
			t.Errorf("table %s: %s must directly follow the primary key columns, got order %v", table, name, columns)
			return
		}
	}
}

func TestTimestampColumnsAreUnixMilliseconds(t *testing.T) {
	body := stripLineComments(baselineSQL())
	if strings.Contains(strings.ToUpper(body), "DATETIME") {
		t.Fatal("schema must not use DATETIME columns")
	}
	optional := map[string]bool{
		"used_at": true, "revoked_at": true, "last_polled_at": true, "last_seen_at": true,
	}
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	for _, match := range matches {
		table := match[1]
		for _, column := range columnPattern.FindAllStringSubmatch(match[2], -1) {
			name, definition := column[1], column[2]
			if !strings.HasSuffix(name, "_at") {
				continue
			}
			if !strings.Contains(definition, "BIGINT NOT NULL") {
				t.Errorf("table %s column %s: want BIGINT NOT NULL, got%s", table, name, definition)
			}
			if !strings.Contains(definition, "Unix 毫秒时间戳") {
				t.Errorf("table %s column %s: comment must state Unix milliseconds", table, name)
			}
			if optional[name] != strings.Contains(definition, "0=未发生") {
				t.Errorf("table %s column %s: only optional events may document 0=未发生", table, name)
			}
		}
	}
}

func TestUserIDsAreUnsignedBigInt(t *testing.T) {
	body := stripLineComments(baselineSQL())
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	for _, match := range matches {
		table := match[1]
		for _, column := range columnPattern.FindAllStringSubmatch(match[2], -1) {
			name, definition := column[1], column[2]
			if !isUserIDColumn(table, name) {
				continue
			}
			if !strings.Contains(definition, "BIGINT UNSIGNED NOT NULL") {
				t.Errorf("table %s column %s: want BIGINT UNSIGNED NOT NULL, got%s", table, name, definition)
			}
		}
	}
}

func TestGeneratedIDsAreAutoIncrement(t *testing.T) {
	body := stripLineComments(baselineSQL())
	matches := tablePattern.FindAllStringSubmatch(body, -1)
	for _, match := range matches {
		table := match[1]
		if table != "user" && table != "mobile_pairing" {
			continue
		}
		found := false
		for _, column := range columnPattern.FindAllStringSubmatch(match[2], -1) {
			if column[1] != "id" {
				continue
			}
			found = true
			if !strings.Contains(column[2], "BIGINT UNSIGNED NOT NULL AUTO_INCREMENT") {
				t.Errorf("table %s id: want BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, got%s", table, column[2])
			}
		}
		if !found {
			t.Errorf("table %s: missing id column", table)
		}
	}
}

func isUserIDColumn(table, column string) bool {
	if column == "user_id" || column == "owner_user_id" {
		return true
	}
	return table == "user" && column == "id"
}

func TestMigrationsAreOrderedAndChecksummed(t *testing.T) {
	for i, migration := range Migrations {
		if migration.Version != int64(i+1) {
			t.Fatalf("migration %s has version %d, want %d", migration.Name, migration.Version, i+1)
		}
		sum := sha256.Sum256([]byte(migration.SQL))
		if want := hex.EncodeToString(sum[:]); migration.Checksum != want {
			t.Errorf("migration %s checksum = %s, want %s", migration.Name, migration.Checksum, want)
		}
		if migration.SQL == "" {
			t.Errorf("migration %s is empty", migration.Name)
		}
	}
}

func TestBaselineTablesDescribeEveryColumnAndIndex(t *testing.T) {
	tables := BaselineTables()
	if len(tables) != len(expectedTables) {
		t.Fatalf("baseline describes %d tables, want %d", len(tables), len(expectedTables))
	}
	byName := make(map[string]Table, len(tables))
	for _, table := range tables {
		byName[table.Name] = table
	}
	user := byName["user"]
	if strings.Join(user.Columns, ",") != "id,created_at,name" {
		t.Errorf("user columns = %v", user.Columns)
	}
	if strings.Join(user.Indexes, ",") != "PRIMARY" {
		t.Errorf("user indexes = %v", user.Indexes)
	}
	identity := byName["user_identity"]
	if strings.Join(identity.Indexes, ",") != "PRIMARY,idx_user_identity_provider_email,idx_user_identity_user_id" {
		t.Errorf("user_identity indexes = %v", identity.Indexes)
	}
	for _, table := range tables {
		if len(table.Columns) == 0 {
			t.Errorf("table %s: no columns parsed", table.Name)
		}
		if len(table.Indexes) == 0 {
			t.Errorf("table %s: no indexes parsed", table.Name)
		}
	}
}

func TestMigrationsAfterBaselineContainOneStatement(t *testing.T) {
	for _, migration := range Migrations[1:] {
		if got := countStatements(migration.SQL); got != 1 {
			t.Errorf("migration %s contains %d SQL statements, want 1", migration.Name, got)
		}
	}
	if got := countStatements(Migrations[0].SQL); got != len(expectedTables) {
		t.Errorf("baseline contains %d SQL statements, want %d", got, len(expectedTables))
	}
}

func TestCountStatementsIgnoresCommentsAndQuotedSemicolons(t *testing.T) {
	cases := map[string]int{
		"ALTER TABLE `t` ADD COLUMN `c` VARCHAR(10) COMMENT 'a; b';":         1,
		"-- one\n/* two; */\nALTER TABLE `t` ADD COLUMN `c` INT;\n# three\n": 1,
		"UPDATE `t` SET `c` = 'it''s; fine'; UPDATE `t` SET `c` = 'x';":      2,
		"CREATE TABLE `t` (`id` INT); ALTER TABLE `t` ADD INDEX `i` (`id`);": 2,
	}
	for sql, want := range cases {
		if got := countStatements(sql); got != want {
			t.Errorf("countStatements(%q) = %d, want %d", sql, got, want)
		}
	}
}

// countStatements 统计顶层分号分隔的语句数，跳过注释和引号内的分号。
func countStatements(sql string) int {
	count := 0
	hasContent := false
	for i := 0; i < len(sql); {
		c := sql[i]
		switch {
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-' || c == '#':
			for i < len(sql) && sql[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			i += 2
			for i+1 < len(sql) && !(sql[i] == '*' && sql[i+1] == '/') {
				i++
			}
			i += 2
		case c == '\'' || c == '"' || c == '`':
			quote := c
			hasContent = true
			i++
			for i < len(sql) {
				if sql[i] == '\\' && quote != '`' && i+1 < len(sql) {
					i += 2
					continue
				}
				if sql[i] == quote {
					if i+1 < len(sql) && sql[i+1] == quote {
						i += 2
						continue
					}
					i++
					break
				}
				i++
			}
		case c == ';':
			if hasContent {
				count++
				hasContent = false
			}
			i++
		case c == ' ' || c == '\t' || c == '\r' || c == '\n':
			i++
		default:
			hasContent = true
			i++
		}
	}
	if hasContent {
		count++
	}
	return count
}
