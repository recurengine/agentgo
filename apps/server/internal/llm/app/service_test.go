package app_test

import (
	"net/url"
	"testing"

	llmapp "server/internal/llm/app"
	"server/internal/llm/domain"
)

func TestProviderCatalogData(t *testing.T) {
	version, catalog, err := llmapp.PresetsApp.Get()
	if err != nil {
		t.Fatal(err)
	}
	if len(version) != 64 {
		t.Fatalf("version must be a sha256 hex string, got %q", version)
	}
	if len(catalog.Presets) < 30 {
		t.Fatalf("expected at least 30 presets, got %d", len(catalog.Presets))
	}
	seen := make(map[string]bool, len(catalog.Presets))
	for _, preset := range catalog.Presets {
		if preset.PresetID == "" {
			t.Fatal("presetId must not be empty")
		}
		if seen[preset.PresetID] {
			t.Fatalf("duplicate presetId: %s", preset.PresetID)
		}
		seen[preset.PresetID] = true
		if preset.Name == "" || preset.Category == "" {
			t.Fatalf("preset %s is missing name/category", preset.PresetID)
		}
		if len(preset.Regions) == 0 || len(preset.Models) == 0 {
			t.Fatalf("preset %s must have regions and models", preset.PresetID)
		}
		for _, region := range preset.Regions {
			if region.RegionID == "" || region.Name == "" || len(region.Endpoints) == 0 {
				t.Fatalf("preset %s has invalid region %+v", preset.PresetID, region)
			}
			for _, endpoint := range region.Endpoints {
				parsed, err := url.Parse(endpoint.BaseURL)
				if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
					t.Fatalf("preset %s has invalid endpoint baseUrl %q", preset.PresetID, endpoint.BaseURL)
				}
				if endpoint.Protocol == "" {
					t.Fatalf("preset %s has empty endpoint protocol", preset.PresetID)
				}
			}
		}
		for _, model := range preset.Models {
			if model.ModelID == "" || model.Capabilities.ContextWindow <= 0 {
				t.Fatalf("preset %s has invalid model %+v", preset.PresetID, model)
			}
			for _, binding := range model.Bindings {
				if binding.Protocol == "" {
					t.Fatalf("preset %s model %s has empty binding protocol", preset.PresetID, model.ModelID)
				}
			}
		}
	}

	kimi := findPreset(catalog.Presets, "kimi")
	if kimi == nil {
		t.Fatal("kimi preset is required")
	}
	if len(kimi.Regions) < 2 {
		t.Fatalf("kimi must expose multiple regions, got %d", len(kimi.Regions))
	}
}

func findPreset(presets []domain.Preset, presetID string) *domain.Preset {
	for index := range presets {
		if presets[index].PresetID == presetID {
			return &presets[index]
		}
	}
	return nil
}
