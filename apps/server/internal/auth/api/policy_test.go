package api

import (
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"

	authdomain "server/internal/auth/domain"
	serverpb "server/pkg/gen/server"
)

func TestPublicProcedurePolicies(t *testing.T) {
	want := map[string]bool{
		serverpb.AuthService_Login_FullMethodName:                  true,
		serverpb.AuthService_PollLogin_FullMethodName:              true,
		serverpb.AuthService_Refresh_FullMethodName:                true,
		serverpb.AuthService_Logout_FullMethodName:                 true,
		serverpb.LLMService_GetProviderPresets_FullMethodName:      true,
		serverpb.AppUpdateService_CheckForcedUpdate_FullMethodName: true,
		serverpb.AppUpdateService_CheckUpdate_FullMethodName:       true,
	}
	got := map[string]bool{}
	for procedure, policy := range procedurePolicies {
		if policy.Public {
			got[procedure] = true
		}
	}
	if len(got) != len(want) {
		t.Fatalf("public procedures = %v, want exactly %v", got, want)
	}
	for procedure := range want {
		if !got[procedure] {
			t.Errorf("procedure %q must be public", procedure)
		}
	}
}

func TestOptionalAuthProcedurePolicies(t *testing.T) {
	policy := procedurePolicyFor(serverpb.MobileService_RedeemLoginCredential_FullMethodName)
	if policy.Public {
		t.Fatal("redeem login credential must not be public")
	}
	if !policy.OptionalAuth {
		t.Fatal("redeem login credential must be optional-auth")
	}
	if !policy.Allows(authdomain.SessionKindMobile) {
		t.Fatal("optional-auth procedure must allow mobile sessions")
	}
	if policy.Allows(authdomain.SessionKindDaemon) {
		t.Fatal("optional-auth procedure must reject daemon sessions")
	}
}

func TestDaemonOnlyProcedurePolicies(t *testing.T) {
	for _, procedure := range []string{
		serverpb.FileService_BeginFileUpload_FullMethodName,
		serverpb.FileService_AppendFileUpload_FullMethodName,
		serverpb.FileService_CommitFileUpload_FullMethodName,
		serverpb.FileService_AbortFileUpload_FullMethodName,
		serverpb.FileService_StatFile_FullMethodName,
		serverpb.MobileService_RegisterComputer_FullMethodName,
	} {
		policy := procedurePolicyFor(procedure)
		if !policy.Allows(authdomain.SessionKindDaemon) {
			t.Errorf("policy for %q must allow daemon sessions", procedure)
		}
		if policy.Allows(authdomain.SessionKindMobile) {
			t.Errorf("policy for %q must reject mobile sessions", procedure)
		}
	}
}

func TestMobileOnlyProcedurePolicies(t *testing.T) {
	for _, procedure := range []string{
		serverpb.FileService_GetFileDownloadURL_FullMethodName,
		serverpb.FileService_ReadFileChunk_FullMethodName,
	} {
		policy := procedurePolicyFor(procedure)
		if !policy.Allows(authdomain.SessionKindMobile) {
			t.Errorf("policy for %q must allow mobile sessions", procedure)
		}
		if policy.Allows(authdomain.SessionKindDaemon) {
			t.Errorf("policy for %q must reject daemon sessions", procedure)
		}
	}
}

func TestDefaultProtectedProcedurePolicy(t *testing.T) {
	for _, procedure := range []string{
		serverpb.AuthService_GetUser_FullMethodName,
		"unknown.Service/UnknownProcedure",
	} {
		policy := procedurePolicyFor(procedure)
		if policy.Public {
			t.Errorf("policy for %q must not be public", procedure)
		}
		if !policy.Allows(authdomain.SessionKindDaemon) || !policy.Allows(authdomain.SessionKindMobile) {
			t.Errorf("policy for %q must allow daemon and mobile sessions", procedure)
		}
	}
}

// registeredServerProcedures 列出生成代码中注册的全部服务端 RPC。
func registeredServerProcedures() map[string]bool {
	files := []protoreflect.FileDescriptor{
		serverpb.File_server_auth_proto,
		serverpb.File_server_clientconfig_proto,
		serverpb.File_server_mobile_proto,
		serverpb.File_server_file_proto,
		serverpb.File_server_llm_proto,
		serverpb.File_server_app_update_proto,
	}
	procedures := map[string]bool{}
	for _, file := range files {
		services := file.Services()
		for index := 0; index < services.Len(); index++ {
			service := services.Get(index)
			methods := service.Methods()
			for methodIndex := 0; methodIndex < methods.Len(); methodIndex++ {
				procedures["/"+string(service.FullName())+"/"+string(methods.Get(methodIndex).Name())] = true
			}
		}
	}
	return procedures
}

// TestProcedurePoliciesMatchGeneratedMethods 防止白名单登记拼写错误或引用已删除的 RPC，
// 并确认所有未登记过程仍落到默认受保护策略。
func TestProcedurePoliciesMatchGeneratedMethods(t *testing.T) {
	registered := registeredServerProcedures()
	if len(registered) == 0 {
		t.Fatal("生成代码中未找到服务端 RPC")
	}
	for procedure := range procedurePolicies {
		if !registered[procedure] {
			t.Errorf("procedurePolicies 登记了不存在的 RPC %q", procedure)
		}
	}
	for procedure := range registered {
		if _, ok := procedurePolicies[procedure]; ok {
			continue
		}
		policy := procedurePolicyFor(procedure)
		if policy.Public || policy.OptionalAuth {
			t.Errorf("未登记 RPC %q 不应放行", procedure)
		}
		if !policy.Allows(authdomain.SessionKindDaemon) || !policy.Allows(authdomain.SessionKindMobile) {
			t.Errorf("未登记 RPC %q 必须使用默认受保护策略", procedure)
		}
	}
}
