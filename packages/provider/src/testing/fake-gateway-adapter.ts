import type { AgentCommandList } from '@agentgo/core/agent-command';
import type {
  AgentCommandQuery,
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  GatewayTurnInfo,
  ModelRef,
  OpenSessionInput,
  ProviderAdapter,
  SwitchResult,
  TurnInput,
} from '../types.js';
import type { TranscriptSource } from '../transcript-source.js';

interface AnthropicEvent {
  type?: string;
  delta?: { type?: string; text?: string; stop_reason?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { id?: string };
  error?: { type?: string; message?: string };
}

/** Command probes received by the fake gateway adapter, for integration tests. */
export interface FakeGatewayCommandProbe {
  gateway: GatewayTurnInfo;
  modelRef: AgentCommandQuery['modelRef'];
  effort: AgentCommandQuery['effort'];
  at: number;
}

export const fakeGatewayCommandProbes: FakeGatewayCommandProbe[] = [];

export class FakeGatewayProviderAdapter implements ProviderAdapter {
  private controller: AbortController | null = null;

  describe(): AgentDescriptor {
    return {
      id: 'fake-gateway-agent',
      name: 'Fake Gateway Agent',
      version: '0.1.0',
      provider: 'fake',
      inboundProtocol: 'anthropic_messages',
      switchMode: 'perTurn',
      capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
      gatewayRouting: true,
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  async openSession(_input: OpenSessionInput): Promise<void> {
    // no child process; each turn performs a real HTTP request to the embedded gateway
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (input.gateway === undefined) {
      return { commands: [], state: 'unavailable', code: 'probe_requires_turn' };
    }
    fakeGatewayCommandProbes.push({
      gateway: input.gateway,
      modelRef: input.modelRef,
      effort: input.effort,
      at: Date.now(),
    });
    // Touch the gateway with the probe token so tests can verify it is valid
    // during the probe and revoked afterwards.
    const response = await fetch(`${input.gateway.url}/v1/models`, {
      headers: { 'x-api-key': input.gateway.token },
    });
    if (!response.ok) {
      return {
        commands: [],
        state: 'error',
        code: 'gateway_probe_failed',
        detail: `gateway returned ${response.status}`,
      };
    }
    return {
      commands: [
        {
          name: 'fake-gateway-review',
          description: 'Review through the model gateway',
          source: 'fake',
        },
      ],
      state: 'ready',
    };
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (input.route !== 'gateway' || input.gateway === undefined) {
      yield { type: 'error', message: 'gateway route is required', code: 'agent_no_endpoint_override' };
      return;
    }
    this.controller = new AbortController();
    const response = await fetch(`${input.gateway.url}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': input.gateway.token,
      },
      body: JSON.stringify({
        model: `agentgo/${input.modelRef.providerId}/${input.modelRef.modelId}`,
        max_tokens: 128,
        stream: true,
        messages: [{ role: 'user', content: input.input }],
      }),
      signal: this.controller.signal,
    });
    if (!response.ok) {
      let message = `gateway returned ${response.status}`;
      try {
        const body = (await response.json()) as {
          error?: { message?: string; code?: string; type?: string };
        };
        message = body.error?.message ?? message;
        yield {
          type: 'error',
          message,
          code: body.error?.code ?? body.error?.type ?? 'upstream_error',
        };
      } catch {
        yield { type: 'error', message, code: 'upstream_error' };
      }
      return;
    }
    const text = await response.text();
    let accumulated = '';
    for (const line of text.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice('data: '.length);
      let event: AnthropicEvent;
      try {
        event = JSON.parse(data) as AnthropicEvent;
      } catch {
        continue;
      }
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        const delta = event.delta.text ?? '';
        accumulated += delta;
        yield { type: 'delta', text: delta };
      } else if (event.type === 'message_delta') {
        if (event.usage !== undefined) {
          yield {
            type: 'usage',
            ...(event.usage.input_tokens === undefined
              ? {}
              : { inputTokens: event.usage.input_tokens }),
            ...(event.usage.output_tokens === undefined
              ? {}
              : { outputTokens: event.usage.output_tokens }),
          };
        }
      } else if (event.type === 'message_stop') {
        yield { type: 'completed', text: accumulated };
        return;
      } else if (event.type === 'error') {
        yield {
          type: 'error',
          message: event.error?.message ?? 'gateway error',
          ...(event.error?.type === undefined ? {} : { code: event.error.type }),
        };
        return;
      }
    }
    yield { type: 'completed', text: accumulated };
  }

  async respondPermission(_requestId: string, _allow: boolean): Promise<void> {
    // gateway fake adapter does not ask for permissions
  }

  async interrupt(): Promise<void> {
    this.controller?.abort();
  }

  async close(): Promise<void> {
    this.controller?.abort();
    this.controller = null;
  }

  async switchModel(_ref: ModelRef, _effort: EffortLevel): Promise<SwitchResult> {
    return { ok: true };
  }

  async health(): Promise<AgentHealth> {
    return { ok: true };
  }
}
