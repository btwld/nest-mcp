import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  type ResolvedUpstreamCaller,
  type UpstreamCallerPoolLimits,
  sameCredentials,
} from './upstream-credentials';

/** Longest delay `setTimeout` accepts; longer idle timeouts are capped to it. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** A per-caller upstream connection checked out of the pool for one call. */
export interface UpstreamClientLease {
  readonly client: Client;
  /**
   * Hand the connection back. With `discard` the connection is closed instead
   * of being reused, which is what a call that failed at the connection level
   * should ask for. Calling it more than once has no further effect.
   */
  release(options?: { discard?: boolean }): void;
}

/** What the pool needs from its owner. */
export interface UpstreamClientPoolHost {
  /** Open a connected client that carries the caller's credentials. */
  connect(caller: ResolvedUpstreamCaller): Promise<Client>;
  /** Close a client the pool no longer needs. Must not reject. */
  close(client: Client): Promise<void>;
  /** The pool limits of an upstream. */
  limits(upstreamName: string): UpstreamCallerPoolLimits;
}

interface PoolEntry {
  readonly caller: ResolvedUpstreamCaller;
  /** Settles when the connection is established (or failed to be). */
  ready: Promise<Client>;
  /** Calls currently running on the connection. */
  leases: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  /** No longer handed out; closed once its last lease is released. */
  retired: boolean;
  closing: boolean;
}

/**
 * Bounded, lazily filled pool of upstream connections keyed by upstream and
 * principal. A principal has at most one pooled connection per upstream; it
 * is replaced when the principal's credentials change, closed after
 * `idleTimeoutMs` without calls, and evicted (least recently used first) when
 * the upstream already holds `maxSize` connections.
 */
export class UpstreamClientPool {
  /** upstream name -> principal -> entry, least recently used first. */
  private readonly entries = new Map<string, Map<string, PoolEntry>>();
  private readonly pendingCloses = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly host: UpstreamClientPoolHost) {}

  /**
   * Check out the caller's connection, opening it first when the pool has
   * none for this principal or the pooled one carries other credentials.
   * Rejects when the connection cannot be opened or when the upstream's pool
   * is full and every connection in it is in use.
   */
  async acquire(caller: ResolvedUpstreamCaller): Promise<UpstreamClientLease> {
    if (this.closed) {
      throw new Error(`The connection pool of upstream "${caller.upstreamName}" is closed`);
    }

    const entry = this.checkOut(caller);
    let client: Client;
    try {
      client = await entry.ready;
    } catch (error) {
      this.checkIn(entry, true);
      throw error;
    }

    if (entry.closing) {
      this.checkIn(entry, true);
      throw new Error(`The connection to upstream "${caller.upstreamName}" was closed`);
    }

    let released = false;
    return {
      client,
      release: (options) => {
        if (released) return;
        released = true;
        this.checkIn(entry, options?.discard === true);
      },
    };
  }

  /** Number of connections currently pooled for an upstream. */
  size(upstreamName: string): number {
    return this.entries.get(upstreamName)?.size ?? 0;
  }

  /**
   * Drop every pooled connection of an upstream. Idle connections close now.
   * Connections with calls in flight close when those calls finish, or
   * immediately with `force`. Later calls open fresh connections.
   */
  async closeUpstream(upstreamName: string, options: { force?: boolean } = {}): Promise<void> {
    for (const entry of [...(this.entries.get(upstreamName)?.values() ?? [])]) {
      this.retire(entry);
      if (options.force) this.close(entry);
    }
    this.entries.delete(upstreamName);
    await this.settle();
  }

  /** Close every connection, in use or not, and refuse further checkouts. */
  async closeAll(): Promise<void> {
    this.closed = true;
    for (const pool of [...this.entries.values()]) {
      for (const entry of [...pool.values()]) {
        this.retire(entry);
        this.close(entry);
      }
    }
    this.entries.clear();
    await this.settle();
  }

  private checkOut(caller: ResolvedUpstreamCaller): PoolEntry {
    const { upstreamName, principal } = caller;
    let pool = this.entries.get(upstreamName);
    if (!pool) {
      pool = new Map();
      this.entries.set(upstreamName, pool);
    }

    let entry = pool.get(principal);
    if (entry && !sameCredentials(entry.caller, caller)) {
      // The principal's credentials changed (a rotated token, for example):
      // the pooled connection still authenticates with the old ones.
      this.retire(entry);
      entry = undefined;
    }

    if (entry) {
      pool.delete(principal);
    } else {
      this.makeRoom(upstreamName, pool);
      entry = this.open(caller);
    }
    // (Re-)insert last: the map's order is the least-recently-used order.
    pool.set(principal, entry);

    entry.leases++;
    this.clearIdleTimer(entry);
    return entry;
  }

  private checkIn(entry: PoolEntry, discard: boolean): void {
    entry.leases--;
    if (discard) this.retire(entry);
    if (entry.leases > 0) return;
    if (entry.retired) this.close(entry);
    else this.armIdleTimer(entry);
  }

  private open(caller: ResolvedUpstreamCaller): PoolEntry {
    const entry: PoolEntry = {
      caller,
      ready: undefined as unknown as Promise<Client>,
      leases: 0,
      retired: false,
      closing: false,
    };
    entry.ready = this.host.connect(caller).then(
      (client) => {
        // A connection that closes on its own must not be handed out again.
        client.onclose = () => this.retire(entry);
        return client;
      },
      (error: unknown) => {
        this.retire(entry);
        throw error;
      },
    );
    return entry;
  }

  /** Evict the least recently used idle connection when the upstream's pool is full. */
  private makeRoom(upstreamName: string, pool: Map<string, PoolEntry>): void {
    const { maxSize } = this.host.limits(upstreamName);
    if (pool.size < maxSize) return;

    for (const candidate of pool.values()) {
      if (candidate.leases > 0) continue;
      this.retire(candidate);
      return;
    }
    throw new Error(
      `All ${maxSize} per-caller connections to upstream "${upstreamName}" are in use; raise "callerPool.maxSize" or retry later`,
    );
  }

  /** Take a connection out of the pool; it closes once no call is using it. */
  private retire(entry: PoolEntry): void {
    if (entry.retired) return;
    entry.retired = true;
    this.clearIdleTimer(entry);

    const pool = this.entries.get(entry.caller.upstreamName);
    if (pool?.get(entry.caller.principal) === entry) pool.delete(entry.caller.principal);

    if (entry.leases === 0) this.close(entry);
  }

  private close(entry: PoolEntry): void {
    if (entry.closing) return;
    entry.closing = true;

    const closed: Promise<void> = entry.ready
      .then(
        (client) => this.host.close(client),
        () => undefined,
      )
      .catch(() => undefined)
      .finally(() => {
        this.pendingCloses.delete(closed);
      });
    this.pendingCloses.add(closed);
  }

  private armIdleTimer(entry: PoolEntry): void {
    const { idleTimeoutMs } = this.host.limits(entry.caller.upstreamName);
    if (idleTimeoutMs <= 0) {
      this.retire(entry);
      return;
    }
    if (!Number.isFinite(idleTimeoutMs)) return;

    entry.idleTimer = setTimeout(
      () => this.retire(entry),
      Math.min(idleTimeoutMs, MAX_TIMER_DELAY_MS),
    );
    // An idle connection must not keep the process alive.
    entry.idleTimer.unref?.();
  }

  private clearIdleTimer(entry: PoolEntry): void {
    if (entry.idleTimer === undefined) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  private async settle(): Promise<void> {
    await Promise.all([...this.pendingCloses]);
  }
}
