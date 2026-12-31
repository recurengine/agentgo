package api

import (
	"context"

	llmapp "server/internal/llm/app"
	"server/internal/llm/domain"
	serverpb "server/pkg/gen/server"
)

// LLMAPI 是供应商预设目录入站适配器的进程级单例。
var LLMAPI = new(llmAPI)

type llmAPI struct {
	serverpb.UnimplementedLLMServiceServer
}

func (h *llmAPI) GetProviderPresets(_ context.Context, _ *serverpb.GetProviderPresetsRequest) (*serverpb.GetProviderPresetsReply, error) {
	version, catalog, err := llmapp.PresetsApp.Get()
	if err != nil {
		return nil, err
	}
	presets := make([]*serverpb.ProviderPreset, 0, len(catalog.Presets))
	for _, preset := range catalog.Presets {
		presets = append(presets, toProtoPreset(preset))
	}
	recipes := make([]*serverpb.UsageRecipe, 0, len(catalog.UsageRecipes))
	for _, recipe := range catalog.UsageRecipes {
		recipes = append(recipes, toProtoUsageRecipe(recipe))
	}
	return &serverpb.GetProviderPresetsReply{
		Version:      version,
		Presets:      presets,
		UsageRecipes: recipes,
	}, nil
}

func toProtoUsageRecipe(recipe domain.UsageRecipe) *serverpb.UsageRecipe {
	return &serverpb.UsageRecipe{
		RecipeId:       recipe.RecipeID,
		SchemaVersion:  recipe.SchemaVersion,
		Label:          recipe.Label,
		DefinitionJson: recipe.DefinitionJSON,
	}
}

func toProtoPreset(preset domain.Preset) *serverpb.ProviderPreset {
	regions := make([]*serverpb.PresetRegion, 0, len(preset.Regions))
	for _, region := range preset.Regions {
		regions = append(regions, toProtoRegion(region))
	}
	models := make([]*serverpb.PresetModel, 0, len(preset.Models))
	for _, model := range preset.Models {
		models = append(models, toProtoModel(model))
	}
	return &serverpb.ProviderPreset{
		PresetId:       preset.PresetID,
		Name:           preset.Name,
		Category:       preset.Category,
		WebsiteUrl:     preset.WebsiteURL,
		ApiKeyUrl:      preset.APIKeyURL,
		Keywords:       preset.Keywords,
		Regions:        regions,
		Models:         models,
		DefaultModelId: preset.DefaultModelID,
		DefaultEffort:  preset.DefaultEffort,
		FamilyId:       preset.FamilyID,
		FamilyName:     preset.FamilyName,
		VariantLabel:   preset.VariantLabel,
	}
}

func toProtoRegion(region domain.Region) *serverpb.PresetRegion {
	endpoints := make([]*serverpb.PresetEndpoint, 0, len(region.Endpoints))
	for _, endpoint := range region.Endpoints {
		endpoints = append(endpoints, &serverpb.PresetEndpoint{
			Protocol:      endpoint.Protocol,
			BaseUrl:       endpoint.BaseURL,
			AuthStyle:     endpoint.AuthStyle,
			AuthHeader:    endpoint.AuthHeader,
			Headers:       endpoint.Headers,
			Query:         endpoint.Query,
			ExtraBodyJson: endpoint.ExtraBodyJSON,
			AllowLoopback: endpoint.AllowLoopback,
		})
	}
	return &serverpb.PresetRegion{
		RegionId:  region.RegionID,
		Name:      region.Name,
		Endpoints: endpoints,
	}
}

func toProtoModel(model domain.Model) *serverpb.PresetModel {
	bindings := make([]*serverpb.PresetBinding, 0, len(model.Bindings))
	for _, binding := range model.Bindings {
		bindings = append(bindings, &serverpb.PresetBinding{
			Protocol:        binding.Protocol,
			UpstreamModelId: binding.UpstreamModelID,
		})
	}
	return &serverpb.PresetModel{
		ModelId:         model.ModelID,
		UpstreamModelId: model.UpstreamModelID,
		Capabilities: &serverpb.PresetCapabilities{
			ToolCalling:   model.Capabilities.ToolCalling,
			Vision:        model.Capabilities.Vision,
			Reasoning:     model.Capabilities.Reasoning,
			ContextWindow: model.Capabilities.ContextWindow,
			EffortLevels:  model.Capabilities.EffortLevels,
		},
		Bindings: bindings,
	}
}
