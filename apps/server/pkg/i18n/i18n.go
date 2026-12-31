// Package i18n 提供服务端请求级多语言：按 Accept-Language 协商语言、在 context
// 中传递请求语言，并从多语言文案目录取文本。
//
// 目录键按命名空间组织（当前为 error.*）；后续接口返回等其他用户可见文本复用
// 同一目录与完整性测试。目录由 Go map 字面量维护，不在运行时解析资源文件。
package i18n

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"golang.org/x/text/language"
)

// Locale 是服务端支持的用户语言。
type Locale string

const (
	// LocaleEN 是 English。
	LocaleEN Locale = "en"
	// LocaleZHCN 是简体中文。
	LocaleZHCN Locale = "zh-CN"
)

// Default 是缺失、无法解析或不支持的请求语言时的回退语言。
const Default = LocaleEN

// supportedLocales 与 supportedTags 一一对应；en 在前，matcher 以首个支持 tag
// 作为无匹配时的默认值，因此回退语言与 Default 保持一致。
var (
	supportedLocales = []Locale{LocaleEN, LocaleZHCN}
	supportedTags    = []language.Tag{language.AmericanEnglish, language.SimplifiedChinese}
	matcher          = language.NewMatcher(supportedTags)
)

// Negotiate 按 Accept-Language 协商请求语言；空串、解析失败或无匹配时回退 Default。
func Negotiate(acceptLanguage string) Locale {
	if strings.TrimSpace(acceptLanguage) == "" {
		return Default
	}
	tags, _, err := language.ParseAcceptLanguage(acceptLanguage)
	if err != nil || len(tags) == 0 {
		return Default
	}
	_, index, confidence := matcher.Match(tags...)
	if confidence == language.No || index < 0 || index >= len(supportedLocales) {
		return Default
	}
	return supportedLocales[index]
}

// Supported 报告 locale 是否受支持。
func Supported(locale Locale) bool {
	return locale == LocaleEN || locale == LocaleZHCN
}

type localeKey struct{}

// WithLocale 把请求语言写入 context；不支持的语言回退 Default。
func WithLocale(ctx context.Context, locale Locale) context.Context {
	if !Supported(locale) {
		locale = Default
	}
	return context.WithValue(ctx, localeKey{}, locale)
}

// FromContext 读取 context 中的请求语言；缺失或不支持时返回 Default。
func FromContext(ctx context.Context) Locale {
	locale, ok := ctx.Value(localeKey{}).(Locale)
	if !ok || !Supported(locale) {
		return Default
	}
	return locale
}

// Has 报告 key 在 locale 中是否存在且非空；不支持的 locale 返回 false。
func Has(locale Locale, key Key) bool {
	if !Supported(locale) {
		return false
	}
	entry, ok := messages[key]
	if !ok {
		return false
	}
	return strings.TrimSpace(entry.text(locale)) != ""
}

var placeholderPattern = regexp.MustCompile(`\{(\w+)\}`)

// Translate 返回 locale 下的文案并替换 {name} 占位符。locale 不支持时回退
// Default；键缺失时返回键本身；缺失参数替换为空串。
func Translate(locale Locale, key Key, params map[string]any) string {
	entry, ok := messages[key]
	if !ok {
		return string(key)
	}
	return interpolate(entry.text(locale), params)
}

func interpolate(template string, params map[string]any) string {
	if len(params) == 0 || !strings.Contains(template, "{") {
		return template
	}
	return placeholderPattern.ReplaceAllStringFunc(template, func(match string) string {
		name := match[1 : len(match)-1]
		value, ok := params[name]
		if !ok || value == nil {
			return ""
		}
		return fmt.Sprint(value)
	})
}

// text 返回 locale 对应的文案；不支持的 locale 回退 Default（en）。
func (m message) text(locale Locale) string {
	if locale == LocaleZHCN {
		return m.zhCN
	}
	return m.en
}
