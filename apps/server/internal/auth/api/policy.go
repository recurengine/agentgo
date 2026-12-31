package api

import (
	authdomain "server/internal/auth/domain"
	serverpb "server/pkg/gen/server"
)

// ProcedurePolicy 描述单个 RPC 过程的认证策略。
type ProcedurePolicy struct {
	// Public 表示无需认证；携带有效 token 时仍会挂载会话，无效 token 被忽略。
	Public bool
	// OptionalAuth 表示匿名可调用；但携带 Authorization 时必须认证成功并满足 Kinds。
	OptionalAuth bool
	// Kinds 是允许调用的会话类型；Public 为 true 时忽略。
	Kinds map[authdomain.SessionKind]bool
}

// Allows 判断策略是否允许指定会话类型调用。
func (p ProcedurePolicy) Allows(kind authdomain.SessionKind) bool {
	return p.Public || p.Kinds[kind]
}

var (
	daemonOnlyKinds = map[authdomain.SessionKind]bool{
		authdomain.SessionKindDaemon: true,
	}
	mobileOnlyKinds = map[authdomain.SessionKind]bool{
		authdomain.SessionKindMobile: true,
	}
	userProcedureKinds = map[authdomain.SessionKind]bool{
		authdomain.SessionKindDaemon: true,
		authdomain.SessionKindMobile: true,
	}

	// procedurePolicies 是服务端统一的鉴权白名单：免鉴权、可选鉴权与按会话类型
	// 限制的 RPC 全部在此登记；未登记的过程使用 defaultProtectedPolicy。
	procedurePolicies = map[string]ProcedurePolicy{
		// —— 免鉴权白名单：登录/刷新/登出与只读供应商目录 ——
		serverpb.AuthService_Login_FullMethodName:                  {Public: true},
		serverpb.AuthService_PollLogin_FullMethodName:              {Public: true},
		serverpb.AuthService_Refresh_FullMethodName:                {Public: true},
		serverpb.AuthService_Logout_FullMethodName:                 {Public: true},
		serverpb.LLMService_GetProviderPresets_FullMethodName:      {Public: true},
		serverpb.AppUpdateService_CheckForcedUpdate_FullMethodName: {Public: true},
		serverpb.AppUpdateService_CheckUpdate_FullMethodName:       {Public: true},

		// —— 可选鉴权：匿名可兑换登录凭证，带 token 时必须是手机会话 ——
		serverpb.MobileService_RedeemLoginCredential_FullMethodName: {
			OptionalAuth: true,
			Kinds:        mobileOnlyKinds,
		},

		// —— 仅 Daemon 云会话 ——
		serverpb.FileService_BeginFileUpload_FullMethodName:         {Kinds: daemonOnlyKinds},
		serverpb.FileService_AppendFileUpload_FullMethodName:        {Kinds: daemonOnlyKinds},
		serverpb.FileService_CommitFileUpload_FullMethodName:        {Kinds: daemonOnlyKinds},
		serverpb.FileService_AbortFileUpload_FullMethodName:         {Kinds: daemonOnlyKinds},
		serverpb.FileService_StatFile_FullMethodName:                {Kinds: daemonOnlyKinds},
		serverpb.MobileService_RegisterComputer_FullMethodName:      {Kinds: daemonOnlyKinds},
		serverpb.MobileService_RevokeLoginCredential_FullMethodName: {Kinds: daemonOnlyKinds},

		// —— 仅手机根会话 ——
		serverpb.FileService_GetFileDownloadURL_FullMethodName: {Kinds: mobileOnlyKinds},
		serverpb.FileService_ReadFileChunk_FullMethodName:      {Kinds: mobileOnlyKinds},
	}

	defaultProtectedPolicy = ProcedurePolicy{Kinds: userProcedureKinds}
)

// procedurePolicyFor 返回过程的认证策略；未登记的过程使用默认受保护策略。
func procedurePolicyFor(procedure string) ProcedurePolicy {
	if policy, ok := procedurePolicies[procedure]; ok {
		return policy
	}
	return defaultProtectedPolicy
}
