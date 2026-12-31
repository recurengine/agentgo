package api

import (
	"testing"

	"server/internal/llm/domain"
)

func TestToProtoPresetEndpointCustomization(t *testing.T) {
	proto := toProtoPreset(domain.Preset{
		PresetID: "demo",
		Regions: []domain.Region{
			{
				RegionID: "cn",
				Name:     "默认",
				Endpoints: []domain.Endpoint{
					{
						Protocol:      "openai_chat",
						BaseURL:       "https://example.com/v1",
						AuthStyle:     "header",
						AuthHeader:    "api-key",
						Headers:       map[string]string{"X-Tenant": "demo"},
						Query:         map[string]string{"api-version": "2024-10-21"},
						ExtraBodyJSON: `{"temperature":0.2}`,
						AllowLoopback: true,
					},
				},
			},
		},
	})
	if len(proto.Regions) != 1 || len(proto.Regions[0].Endpoints) != 1 {
		t.Fatalf("unexpected regions: %+v", proto.Regions)
	}
	endpoint := proto.Regions[0].Endpoints[0]
	if endpoint.AuthStyle != "header" || endpoint.AuthHeader != "api-key" {
		t.Fatalf("auth fields not forwarded: %+v", endpoint)
	}
	if endpoint.Headers["X-Tenant"] != "demo" {
		t.Fatalf("headers not forwarded: %+v", endpoint.Headers)
	}
	if endpoint.Query["api-version"] != "2024-10-21" {
		t.Fatalf("query not forwarded: %+v", endpoint.Query)
	}
	if endpoint.ExtraBodyJson != `{"temperature":0.2}` {
		t.Fatalf("extraBodyJson not forwarded: %q", endpoint.ExtraBodyJson)
	}
	if !endpoint.AllowLoopback {
		t.Fatal("allowLoopback not forwarded")
	}
}

func TestToProtoUsageRecipe(t *testing.T) {
	proto := toProtoUsageRecipe(domain.UsageRecipe{
		RecipeID:       "deepseek-balance",
		SchemaVersion:  1,
		Label:          "DeepSeek 余额",
		DefinitionJSON: `{"recipeId":"deepseek-balance","schemaVersion":1}`,
	})
	if proto.RecipeId != "deepseek-balance" || proto.SchemaVersion != 1 {
		t.Fatalf("recipe identity not forwarded: %+v", proto)
	}
	if proto.Label != "DeepSeek 余额" {
		t.Fatalf("label not forwarded: %q", proto.Label)
	}
	if proto.DefinitionJson != `{"recipeId":"deepseek-balance","schemaVersion":1}` {
		t.Fatalf("definition not forwarded: %q", proto.DefinitionJson)
	}
}
