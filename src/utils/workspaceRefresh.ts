export type RefreshScope = 'full' | 'alerts' | 'preferences';

export function mergeRefreshScopes(scopes: ReadonlySet<RefreshScope>): RefreshScope {
  return scopes.has('full') || scopes.size > 1 ? 'full'
    : scopes.has('alerts') ? 'alerts' : 'preferences';
}

export class WorkspaceRefreshCoordinator {
  private inFlight: Promise<void> | null = null;
  private queued = new Set<RefreshScope>();
  private generation = 0;

  refresh(scope: RefreshScope, execute: (scope: RefreshScope) => Promise<void>): Promise<void> {
    if (this.inFlight) {
      this.queued.add(scope);
      return this.inFlight;
    }

    const generation = this.generation;
    const run = async () => {
      let next: RefreshScope | undefined = scope;
      while (next && generation === this.generation) {
        await execute(next);
        if (generation !== this.generation) return;
        const pending = this.queued;
        next = pending.size ? mergeRefreshScopes(pending) : undefined;
        pending.clear();
      }
    };
    const promise = run().finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  reset(): void {
    this.generation++;
    this.queued.clear();
    this.inFlight = null;
  }
}
