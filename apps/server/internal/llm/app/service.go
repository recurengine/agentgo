package app

import (
	"sync"

	"server/internal/llm/data"
	"server/internal/llm/domain"
	"server/pkg/apperr"
)

// PresetsApp 是只读供应商预设目录的进程级单例。
var PresetsApp = new(presetsApp)

type presetsApp struct {
	once sync.Once
	err  error
}

// Get 返回目录版本与全局目录；目录为空时返回稳定错误。
func (a *presetsApp) Get() (string, domain.Catalog, error) {
	a.once.Do(func() {
		if len(data.Catalog.Presets) == 0 {
			a.err = apperr.ErrProviderCatalogUnavailable
		}
	})
	return data.Version, data.Catalog, a.err
}
