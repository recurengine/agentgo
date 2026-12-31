package logger

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	gormlogger "gorm.io/gorm/logger"
)

func restoreGlobals(t *testing.T) {
	t.Helper()
	previousSlog := slog.Default()
	previousGorm := gormlogger.Default
	t.Cleanup(func() {
		slog.SetDefault(previousSlog)
		gormlogger.Default = previousGorm
	})
}

func TestHandlerLevelFiltering(t *testing.T) {
	restoreGlobals(t)
	var buf bytes.Buffer
	slog.SetDefault(slog.New(newHandler(slog.LevelWarn, &buf)))

	slog.Debug("debug line")
	slog.Info("info line")
	slog.Warn("warn line")
	slog.Error("error line")

	output := buf.String()
	if strings.Contains(output, "debug line") || strings.Contains(output, "info line") {
		t.Fatalf("logs below warn level must be filtered: %s", output)
	}
	if !strings.Contains(output, "warn line") || !strings.Contains(output, "error line") {
		t.Fatalf("warn/error logs missing: %s", output)
	}
}

func TestJSONFormat(t *testing.T) {
	restoreGlobals(t)
	var buf bytes.Buffer
	slog.SetDefault(slog.New(newHandler(slog.LevelInfo, &buf)))

	slog.Info("hello", "answer", 42)

	var record map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &record); err != nil {
		t.Fatalf("log line is not JSON: %v: %q", err, buf.String())
	}
	if record["msg"] != "hello" || record["level"] != "info" {
		t.Fatalf("unexpected record: %+v", record)
	}
	if record["answer"] != float64(42) {
		t.Fatalf("attr answer = %v", record["answer"])
	}
	source, ok := record["source"].(string)
	if !ok || !strings.HasPrefix(source, "logger/logger_test:") {
		t.Fatalf("source = %v, want short 目录/文件:行号", record["source"])
	}
	timeValue, ok := record["time"].(string)
	if !ok || len(timeValue) != len("2006-01-02 15:04:05.000") {
		t.Fatalf("time = %v", record["time"])
	}
}

func TestInitConsoleReturnsNoCloser(t *testing.T) {
	restoreGlobals(t)
	closer, err := Init(Options{Output: OutputConsole, Level: slog.LevelInfo})
	if err != nil {
		t.Fatalf("Init console: %v", err)
	}
	if closer != nil {
		t.Fatalf("console mode must not return a closer: %T", closer)
	}
}

func TestInitFileWritesJSON(t *testing.T) {
	restoreGlobals(t)
	dir := filepath.Join(t.TempDir(), "logs")
	closer, err := Init(Options{
		Output: OutputFile, Dir: dir, Level: slog.LevelDebug,
		MaxSizeMB: 100, MaxBackups: 30, MaxAgeDays: 30,
	})
	if err != nil {
		t.Fatalf("Init file: %v", err)
	}
	slog.Info("to file", "key", "value")
	if closer != nil {
		if err := closer.Close(); err != nil {
			t.Fatalf("close logger: %v", err)
		}
	}

	data, err := os.ReadFile(filepath.Join(dir, logFileName))
	if err != nil {
		t.Fatalf("read log file: %v", err)
	}
	if !strings.Contains(string(data), `"msg":"to file"`) || !strings.Contains(string(data), `"key":"value"`) {
		t.Fatalf("unexpected log file content: %s", data)
	}
}

func TestInitFileRotates(t *testing.T) {
	restoreGlobals(t)
	dir := t.TempDir()
	closer, err := Init(Options{
		Output: OutputFile, Dir: dir, Level: slog.LevelInfo,
		MaxSizeMB: 1, MaxBackups: 30, MaxAgeDays: 30,
	})
	if err != nil {
		t.Fatalf("Init file: %v", err)
	}
	// lumberjack 拒绝单条超过 MaxSize 的写入，按 100 KiB 分批写到超过 1 MiB 后触发轮转。
	chunk := strings.Repeat("x", 100<<10)
	for range 12 {
		slog.Info(chunk)
	}
	if closer != nil {
		if err := closer.Close(); err != nil {
			t.Fatalf("close logger: %v", err)
		}
	}

	backups, err := filepath.Glob(filepath.Join(dir, "server-*.log"))
	if err != nil {
		t.Fatalf("glob backups: %v", err)
	}
	if len(backups) == 0 {
		t.Fatalf("expected rotated backup in %s", dir)
	}
	if _, err := os.Stat(filepath.Join(dir, logFileName)); err != nil {
		t.Fatalf("active log file missing: %v", err)
	}
}

func TestInitFileRequiresCreatableDir(t *testing.T) {
	restoreGlobals(t)
	parent := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(parent, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Init(Options{Output: OutputFile, Dir: filepath.Join(parent, "logs")}); err == nil {
		t.Fatal("Init must fail when the log dir cannot be created")
	}
}

func TestGormLoggerSharesWriter(t *testing.T) {
	restoreGlobals(t)
	var buf bytes.Buffer
	gormLogger := newGormLogger(&buf)
	gormLogger.Error(context.Background(), "boom %s", "x")
	if !strings.Contains(buf.String(), "boom x") {
		t.Fatalf("gorm log not written to target writer: %q", buf.String())
	}
}
