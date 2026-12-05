import { AgentProvider } from "../types/provider";

export class ProviderRegistry {
  private readonly providers = new Map<string, AgentProvider>();

  register(provider: AgentProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(providerId: string): AgentProvider | undefined {
    return this.providers.get(providerId);
  }

  list(): AgentProvider[] {
    return Array.from(this.providers.values());
  }
}
