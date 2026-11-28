import type { GatewayAdapter } from '../adapters/GatewayAdapter';

export interface RouterOptions {
  // Consecutive failures after which a provider is treated as unhealthy.
  failureThreshold?: number;
  // How long an unhealthy provider is left alone, in milliseconds.
  cooldownMs?: number;
  // The clock, replaceable so tests do not have to wait.
  now?: () => number;
}

interface Health {
  failures: number;
  unhealthyUntil: number;
}

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30_000;

export class ProviderRouter {
  private readonly adapters: Map<string, GatewayAdapter>;
  private readonly health = new Map<string, Health>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(
    adapters: GatewayAdapter[],
    private readonly primary: string,
    options: RouterOptions = {},
  ) {
    this.adapters = new Map(adapters.map((adapter) => [adapter.name, adapter]));

    if (!this.adapters.has(primary)) {
      throw new Error(`Primary provider "${primary}" is not one of: ${[...this.adapters.keys()].join(', ')}`);
    }

    for (const name of this.adapters.keys()) {
      this.health.set(name, { failures: 0, unhealthyUntil: 0 });
    }

    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  // Returns the provider to use for a new charge: the primary one while it is healthy, otherwise
  // the first healthy one of the others. Throws when none is healthy.
  select(): GatewayAdapter {
    const inOrder = [this.primary, ...[...this.adapters.keys()].filter((name) => name !== this.primary)];
    const name = inOrder.find((candidate) => this.isHealthy(candidate));

    if (name === undefined) {
      throw new Error('No healthy provider is available');
    }

    return this.adapters.get(name) as GatewayAdapter;
  }

  // Returns the provider with this name, healthy or not. Work on an existing charge has to go to
  // the provider that handled it, whichever one is primary now.
  get(name: string): GatewayAdapter {
    const adapter = this.adapters.get(name);

    if (adapter === undefined) {
      throw new Error(`Unknown provider "${name}"`);
    }

    return adapter;
  }

  // A provider answered. Only a success clears the failure count, so after a cooldown a provider
  // that is still broken is tripped again by a single failure.
  recordSuccess(name: string): void {
    const health = this.healthOf(name);

    health.failures = 0;
    health.unhealthyUntil = 0;
  }

  // A call to the provider threw. Callers report errors only, not a provider answering "failed".
  recordFailure(name: string): void {
    const health = this.healthOf(name);

    health.failures += 1;

    if (health.failures >= this.failureThreshold) {
      health.unhealthyUntil = this.now() + this.cooldownMs;
    }
  }

  private isHealthy(name: string): boolean {
    return this.now() >= this.healthOf(name).unhealthyUntil;
  }

  private healthOf(name: string): Health {
    const health = this.health.get(name);

    if (health === undefined) {
      throw new Error(`Unknown provider "${name}"`);
    }

    return health;
  }
}