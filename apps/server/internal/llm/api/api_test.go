package api_test

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/grpc"

	authapi "server/internal/auth/api"
	llmapi "server/internal/llm/api"
	"server/pkg/connectx"
	serverpb "server/pkg/gen/server"
	serverconnect "server/pkg/gen/server/serverconnect"
	"server/pkg/testutil"
)

func TestProviderCatalogIsPublic(t *testing.T) {
	server := testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterLLMServiceServer(registrar, llmapi.LLMAPI)
		serverpb.RegisterAuthServiceServer(registrar, authapi.AuthAPI)
	}, connectx.ErrorInterceptor, authapi.Interceptor)

	client := serverconnect.NewLLMServiceClient(server.Client(), server.URL)
	reply, err := client.GetProviderPresets(
		context.Background(),
		connect.NewRequest(&serverpb.GetProviderPresetsRequest{}),
	)
	if err != nil {
		t.Fatal(err)
	}
	if reply.Msg.Version == "" {
		t.Fatal("catalog version must not be empty")
	}
	if len(reply.Msg.Presets) < 30 {
		t.Fatalf("expected at least 30 presets, got %d", len(reply.Msg.Presets))
	}
	var kimi *serverpb.ProviderPreset
	for _, preset := range reply.Msg.Presets {
		if preset.PresetId == "kimi" {
			kimi = preset
			break
		}
	}
	if kimi == nil {
		t.Fatal("kimi preset is required")
	}
	if len(kimi.Regions) < 2 {
		t.Fatalf("kimi must expose multiple regions, got %d", len(kimi.Regions))
	}
	if len(kimi.Regions[0].Endpoints) == 0 {
		t.Fatal("kimi region must expose endpoints")
	}
	if kimi.DefaultModelId == "" || kimi.DefaultEffort == "" {
		t.Fatalf("kimi preset must expose default model and effort, got %q/%q", kimi.DefaultModelId, kimi.DefaultEffort)
	}
	requiredBatchThree := map[string]*serverpb.ProviderPreset{}
	for _, preset := range reply.Msg.Presets {
		switch preset.PresetId {
		case "github-copilot", "xai-oauth", "aws-bedrock":
			requiredBatchThree[preset.PresetId] = preset
		}
	}
	for _, id := range []string{"github-copilot", "xai-oauth", "aws-bedrock"} {
		preset := requiredBatchThree[id]
		if preset == nil {
			t.Fatalf("batch three preset %s is required", id)
		}
		if preset.DefaultModelId == "" || len(preset.Models) == 0 || len(preset.Regions) == 0 {
			t.Fatalf("batch three preset %s is incomplete", id)
		}
	}
	bedrock := requiredBatchThree["aws-bedrock"]
	if len(bedrock.Regions) < 4 {
		t.Fatalf("aws-bedrock must expose multiple regions, got %d", len(bedrock.Regions))
	}
	var bedrockAnthropic, bedrockOpenAI bool
	for _, endpoint := range bedrock.Regions[0].Endpoints {
		switch endpoint.Protocol {
		case "anthropic_messages":
			bedrockAnthropic = endpoint.AuthStyle == "x-api-key" &&
				endpoint.Headers["anthropic-version"] == "2023-06-01"
		case "openai_chat":
			bedrockOpenAI = endpoint.AuthStyle == "bearer"
		}
	}
	if !bedrockAnthropic || !bedrockOpenAI {
		t.Fatalf("aws-bedrock endpoints are incomplete: %+v", bedrock.Regions[0].Endpoints)
	}
	if len(reply.Msg.UsageRecipes) < 12 {
		t.Fatalf("expected at least 12 usage recipes, got %d", len(reply.Msg.UsageRecipes))
	}
	var deepseekRecipe *serverpb.UsageRecipe
	for _, recipe := range reply.Msg.UsageRecipes {
		if recipe.RecipeId == "deepseek-balance" {
			deepseekRecipe = recipe
			break
		}
	}
	if deepseekRecipe == nil || deepseekRecipe.SchemaVersion != 1 || deepseekRecipe.DefinitionJson == "" {
		t.Fatalf("deepseek usage recipe must be exposed with definition, got %+v", deepseekRecipe)
	}

	authClient := serverconnect.NewAuthServiceClient(server.Client(), server.URL)
	if _, err := authClient.GetUser(
		context.Background(),
		connect.NewRequest(&serverpb.GetUserRequest{}),
	); err == nil {
		t.Fatal("unauthenticated protected RPC must still fail")
	}
}

func TestProviderCatalogOverGRPCWebAndJSON(t *testing.T) {
	server := testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterLLMServiceServer(registrar, llmapi.LLMAPI)
	}, connectx.ErrorInterceptor, authapi.Interceptor)

	cases := []struct {
		name    string
		options []connect.ClientOption
	}{
		{name: "grpc-web", options: []connect.ClientOption{connect.WithGRPCWeb()}},
		{name: "json", options: []connect.ClientOption{connect.WithProtoJSON()}},
	}
	for _, tc := range cases {
		client := serverconnect.NewLLMServiceClient(
			server.Client(), server.URL, tc.options...,
		)
		reply, err := client.GetProviderPresets(
			context.Background(),
			connect.NewRequest(&serverpb.GetProviderPresetsRequest{}),
		)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if reply.Msg.Version == "" {
			t.Fatalf("%s: catalog version must not be empty", tc.name)
		}
	}
}
