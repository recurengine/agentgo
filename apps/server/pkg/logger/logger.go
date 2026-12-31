// Package logger 初始化服务端进程级日志：控制台或 lumberjack 滚动文件。
package logger

import (
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"gopkg.in/natefinch/lumberjack.v2"
	gormlogger "gorm.io/gorm/logger"
)

// 日志输出位置。
const (
	OutputConsole = "console"
	OutputFile    = "file"
)

// logFileName 是滚动日志的主文件名；轮转后备份为 server-<时间戳>.log。
const logFileName = "server.log"

// Options 是日志初始化参数，由配置层提供并已完成校验。
type Options struct {
	Output     string
	Dir        string
	Level      slog.Level
	MaxSizeMB  int
	MaxBackups int
	MaxAgeDays int
	Compress   bool
}

// Init 初始化全局 slog 与 GORM 日志；file 模式返回需要关闭的 Closer。
func Init(opts Options) (io.Closer, error) {
	writer := io.Writer(os.Stdout)
	var closer io.Closer
	if opts.Output == OutputFile {
		if err := os.MkdirAll(opts.Dir, 0o755); err != nil {
			return nil, fmt.Errorf("create log dir %q: %w", opts.Dir, err)
		}
		rotating := &lumberjack.Logger{
			Filename:   filepath.Join(opts.Dir, logFileName),
			MaxSize:    opts.MaxSizeMB,
			MaxBackups: opts.MaxBackups,
			MaxAge:     opts.MaxAgeDays,
			Compress:   opts.Compress,
			LocalTime:  true,
		}
		writer = rotating
		closer = rotating
	}

	slog.SetDefault(slog.New(newHandler(opts.Level, writer)))
	gormlogger.Default = newGormLogger(writer)
	return closer, nil
}

func newHandler(level slog.Level, writer io.Writer) slog.Handler {
	return slog.NewJSONHandler(writer, &slog.HandlerOptions{
		AddSource:   true,
		Level:       level,
		ReplaceAttr: ReplaceAttr,
	})
}

// newGormLogger 让 GORM 的慢查询/错误日志与 slog 写到同一目标，避免 file 模式漏到容器 stdout。
func newGormLogger(writer io.Writer) gormlogger.Interface {
	return gormlogger.New(stdlog.New(writer, "\r\n", stdlog.LstdFlags), gormlogger.Config{
		SlowThreshold:             200 * time.Millisecond,
		LogLevel:                  gormlogger.Warn,
		IgnoreRecordNotFoundError: false,
		Colorful:                  false,
	})
}

// ReplaceAttr 统一日志格式：time 毫秒、level 小写、source 截短为 目录/文件:行号。
func ReplaceAttr(groups []string, a slog.Attr) slog.Attr {
	switch a.Key {
	case slog.TimeKey:
		a.Value = slog.StringValue(a.Value.Time().Format("2006-01-02 15:04:05.000"))
	case slog.LevelKey:
		a.Value = slog.StringValue(strings.ToLower(a.Value.String()))
	case slog.SourceKey:
		if source, ok := a.Value.Any().(*slog.Source); ok {
			a.Value = slog.StringValue(shortSource(source))
		}
	}
	return a
}

func shortSource(source *slog.Source) string {
	file := source.File
	if index := strings.LastIndex(file, "/"); index != -1 {
		if previous := strings.LastIndex(file[:index], "/"); previous != -1 {
			file = file[previous+1:]
		}
	}
	return strings.TrimSuffix(file, ".go") + ":" + strconv.Itoa(source.Line)
}
