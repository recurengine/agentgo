import type { AgentDescriptor, ProviderAdapter } from './types.js';

export type ProviderFactory = () => ProviderAdapter;

export class ProviderRegistry {
  private readonly factories = new Map<string, ProviderFactory>();
  private readonly descriptors = new Map<string, AgentDescriptor>();

  register(descriptor: AgentDescriptor, factory: ProviderFactory): void {
    if (this.factories.has(descriptor.id)) {
      throw new Error(`agent adapter already registered: ${descriptor.id}`);
    }
    this.descriptors.set(descriptor.id, descriptor);
    this.factories.set(descriptor.id, factory);
  }

  get(agentId: string): ProviderAdapter {
    const factory = this.factories.get(agentId);
    if (factory === undefined) {
      throw new Error(`agent adapter not registered: ${agentId}`);
    }
    return factory();
  }

  describe(agentId: string): AgentDescriptor {
    const descriptor = this.descriptors.get(agentId);
    if (descriptor === undefined) {
      throw new Error(`agent adapter not registered: ${agentId}`);
    }
    return descriptor;
  }

  list(): AgentDescriptor[] {
    return [...this.factories.keys()].map((id) => this.describe(id));
  }
}
