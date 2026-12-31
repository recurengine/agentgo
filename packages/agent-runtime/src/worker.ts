import type { AgentCommandList } from '@agentgo/core/agent-command';
import type {
  AgentCommandQuery,
  AgentEvent,
  AgentHealth,
  NativeContextCapabilities,
  NativeContextRef,
  NativeContextResumeInput,
  NativeContextResumeResult,
  NativeContextStatus,
  NativeTranscriptFile,
  NativeTranscriptSink,
  ProviderAdapter,
  SteerTurnInput,
  SwitchResult,
  TranscriptSource,
  TurnInput,
  EffortLevel,
  ModelRef,
} from '@agentgo/provider';

export interface SessionWorkerOptions {
  adapter: ProviderAdapter;
  sessionId: string;
  workspacePath: string;
  env?: Record<string, string>;
  transcriptSink?: NativeTranscriptSink;
  nativeContext?: NativeContextRef;
}

export class SessionWorker {
  private opened = false;
  private closed = false;

  constructor(private readonly options: SessionWorkerOptions) {}

  get sessionId(): string {
    return this.options.sessionId;
  }

  get descriptor() {
    return this.options.adapter.describe();
  }

  transcriptSource(): TranscriptSource {
    return this.options.adapter.transcriptSource();
  }

  nativeContextCapabilities(): NativeContextCapabilities | undefined {
    return (
      this.options.adapter.nativeContextCapabilities?.() ??
      this.options.adapter.describe().nativeContext
    );
  }

  nativeContextStatus(): NativeContextStatus | undefined {
    return this.options.adapter.nativeContextStatus?.();
  }

  async resumeNativeContext(
    input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult> {
    if (!this.opened || this.closed) {
      return { ok: false, code: 'worker_not_open', message: 'session worker is not open' };
    }
    if (this.options.adapter.resumeNativeContext === undefined) {
      return {
        ok: false,
        code: 'unsupported',
        message: 'adapter does not support native context preflight',
      };
    }
    return this.options.adapter.resumeNativeContext(input);
  }

  async flushNative(): Promise<void> {
    await this.options.adapter.flushNative?.();
  }

  nativeTranscriptFiles(): NativeTranscriptFile[] {
    return this.options.adapter.nativeTranscriptFiles?.() ?? [];
  }

  async open(): Promise<void> {
    if (this.opened || this.closed) return;
    await this.options.adapter.openSession({
      sessionId: this.options.sessionId,
      workspacePath: this.options.workspacePath,
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
      ...(this.options.transcriptSink === undefined
        ? {}
        : { transcriptSink: this.options.transcriptSink }),
      ...(this.options.nativeContext === undefined
        ? {}
        : { nativeContext: this.options.nativeContext }),
    });
    this.opened = true;
  }

  async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (!this.opened) throw new Error('session worker is not open');
    for await (const event of this.options.adapter.startTurn(input)) {
      yield event;
    }
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (!this.opened || this.closed) {
      return { commands: [], state: 'unavailable', code: 'worker_not_open' };
    }
    if (this.options.adapter.listCommands === undefined) {
      return { commands: [], state: 'unsupported', code: 'commands_unsupported' };
    }
    return this.options.adapter.listCommands(input);
  }

  async respondPermission(requestId: string, allow: boolean): Promise<void> {
    await this.options.adapter.respondPermission(requestId, allow);
  }

  async switchMode(mode: string): Promise<SwitchResult> {
    if (!this.opened || this.closed) {
      return { ok: false, reason: 'worker_not_open' };
    }
    if (this.options.adapter.switchMode === undefined) {
      return { ok: false, reason: 'mode_switch_unsupported' };
    }
    return this.options.adapter.switchMode(mode);
  }

  async switchModel(ref: ModelRef, effort: EffortLevel): Promise<SwitchResult> {
    if (!this.opened || this.closed) {
      return { ok: false, reason: 'worker_not_open' };
    }
    return this.options.adapter.switchModel(ref, effort);
  }

  async respondPlanApproval(
    approvalId: string,
    optionId: string,
    feedback?: string,
  ): Promise<SwitchResult> {
    if (!this.opened || this.closed) {
      return { ok: false, reason: 'worker_not_open' };
    }
    if (this.options.adapter.respondPlanApproval === undefined) {
      return { ok: false, reason: 'plan_approval_unsupported' };
    }
    return this.options.adapter.respondPlanApproval(approvalId, optionId, feedback);
  }

  async steer(input: SteerTurnInput): Promise<void> {
    if (!this.opened || this.closed) throw new Error('session worker is not open');
    if (this.options.adapter.steer === undefined) {
      throw new Error('agent does not support steering');
    }
    await this.options.adapter.steer(input);
  }

  async interrupt(): Promise<void> {
    await this.options.adapter.interrupt();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.options.adapter.close();
    this.opened = false;
  }

  async health(): Promise<AgentHealth> {
    return this.options.adapter.health();
  }
}
