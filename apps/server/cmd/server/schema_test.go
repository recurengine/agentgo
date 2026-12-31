package main

import (
	"os"
	"strings"
	"testing"

	"server/pkg/db"
)

func TestSchemaHasNoSessionContent(t *testing.T) {
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	// 连续启动两次，验证建库/建表可重复执行。
	for attempt := 1; attempt <= 2; attempt++ {
		if err := db.Open(dsn, db.DefaultPoolConfig()); err != nil {
			t.Fatalf("open database (attempt %d): %v", attempt, err)
		}
	}
	var tables []string
	if err := db.DB.Raw("SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE()").
		Scan(&tables).Error; err != nil {
		t.Fatal(err)
	}
	for _, table := range tables {
		lower := strings.ToLower(table)
		for _, forbidden := range []string{"message", "event", "file_content", "prompt", "response"} {
			if strings.Contains(lower, forbidden) {
				t.Fatalf("session content table present: %s", table)
			}
		}
	}
	for _, required := range []string{
		"user", "user_identity", "login_session", "access_token",
		"computer", "mobile_pairing", "mobile_login_credential",
	} {
		found := false
		for _, table := range tables {
			if table == required {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("required table missing: %s", required)
		}
	}
}
