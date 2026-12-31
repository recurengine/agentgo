package apperr

import (
	"testing"

	serverpb "server/pkg/gen/server"
	"server/pkg/i18n"
)

func TestMessageCatalogCoversEveryCode(t *testing.T) {
	for value, name := range serverpb.ServerErrorCode_name {
		code := serverpb.ServerErrorCode(value)
		if code == serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED {
			continue
		}
		key := i18n.ErrorKey(int32(code))
		for _, locale := range []i18n.Locale{i18n.LocaleEN, i18n.LocaleZHCN} {
			if !i18n.Has(locale, key) {
				t.Fatalf("%s key %q is missing in %s", name, key, locale)
			}
		}
	}
}
