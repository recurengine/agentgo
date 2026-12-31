package app

import (
	"sync"

	authdomain "server/internal/auth/domain"
	"server/internal/auth/provider"
)

var (
	providersMu sync.RWMutex
	providers   = map[authdomain.ProviderID]provider.Provider{}
)

// RegisterProvider 注册一个登录提供方；重复注册会覆盖。
func RegisterProvider(p provider.Provider) {
	providersMu.Lock()
	defer providersMu.Unlock()
	providers[p.ID()] = p
}

// ResetProviders 清空注册表，供测试重置进程级状态。
func ResetProviders() {
	providersMu.Lock()
	defer providersMu.Unlock()
	providers = map[authdomain.ProviderID]provider.Provider{}
}

func providerByID(id authdomain.ProviderID) (provider.Provider, bool) {
	providersMu.RLock()
	defer providersMu.RUnlock()
	p, ok := providers[id]
	return p, ok
}
