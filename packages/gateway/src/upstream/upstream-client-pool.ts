import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  type ResolvedUpstreamCaller,
  type UpstreamCallerPoolLimits,
  callerKey,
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
  /** {@link callerKey} of the caller: principal and credentials. */
  readonly key: string;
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
 * Bounded, lazily filled pool of upstream connections. A connection belongs
 * to one principal with one set of credentials on one upstream, and is only
 * ever handed to calls that resolve to exactly those. It is closed after
 * `idleTimeoutMs` without calls, and evicted (least recently used first) when
 * the upstream already has `maxSize` connections open.
 */
export class UpstreamClientPool {
  /** upstream name -> caller key -> reusable connection, least recently used first. */
  private readonly reusable = new Map<string, Map<string, PoolEntry>>();
  /**
   * upstream name -> every connection that is open or being opened, including
   * those that are no longer handed out but still finish a call. This is what
   * `maxSize` bounds.
   */
  private readonly open = new Map<string, Set<PoolEntry>>();
  private readonly pendingCloses = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly host: UpstreamClientPoolHost) {}

  /**
   * Check out the caller's connection, opening it first when the pool has
   * none for this principal and these credentials. Rejects when the
   * connection cannot be opened or when the upstream already has `maxSize`
   * connections and every one of them is in use.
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

  /** Number of per-caller connections currently open to an upstream. */
  size(upstreamName: string): number {
    return this.open.get(upstreamName)?.size ?? 0;
  }

  /**
   * Drop every connection of an upstream. Idle connections close now.
   * Connections with calls in flight close when those calls finish, or
   * immediately with `force`. Later calls open fresh connections.
   */
  async closeUpstream(upstreamName: string, options: { force?: boolean } = {}): Promise<void> {
    for (const entry of [...(this.open.get(upstreamName) ?? [])]) {
      this.retire(entry);
      if (options.force) this.close(entry);
    }
    await this.settle();
  }

  /** Close every connection, in use or not, and refuse further checkouts. */
  async closeAll(): Promise<void> {
    this.closed = true;
    for (const entries of [...this.open.values()]) {
      for (const entry of [...entries]) {
        this.retire(entry);
        this.close(entry);
      }
    }
    await this.settle();
  }

  private checkOut(caller: ResolvedUpstreamCaller): PoolEntry {
    const { upstreamName } = caller;
    const key = callerKey(caller);
    let pool = this.reusable.get(upstreamName);
    if (!pool) {
      pool = new Map();
      this.reusable.set(upstreamName, pool);
    }

    let entry = pool.get(key);
    if (entry) {
      pool.delete(key);
    } else {
      this.makeRoom(upstreamName, pool);
      entry = this.openEntry(caller, key);
    }
    // (Re-)insert last: the map's order is the least-recently-used order.
    pool.set(key, entry);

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

  private openEntry(caller: ResolvedUpstreamCaller, key: string): PoolEntry {
    const entry: PoolEntry = {
      caller,
      key,
      ready: undefined as unknown as Promise<Client>,
      leases: 0,
      retired: false,
      closing: false,
    };

    let open = this.open.get(caller.upstreamName);
    if (!open) {
      open = new Set();
      this.open.set(caller.upstreamName, open);
    }
    open.add(entry);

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

  /**
   * Make sure the upstream has fewer than `maxSize` open connections by
   * closing its least recently used idle ones.
   */
  private makeRoom(upstreamName: string, pool: Map<string, PoolEntry>): void {
    const { maxSize } = this.host.limits(upstreamName);

    while (this.size(upstreamName) >= maxSize) {
      let idle: PoolEntry | undefined;
      for (const candidate of pool.values()) {
        if (candidate.leases > 0) continue;
        idle = candidate;
        break;
      }
      if (!idle) {
        throw new Error(
          `All ${maxSize} per-caller connections to upstream "${upstreamName}" are in use; raise "callerPool.maxSize" or retry later`,
        );
      }
      this.retire(idle);
    }
  }

  /** Stop handing a connection out; it closes once no call is using it. */
  private retire(entry: PoolEntry): void {
    if (entry.retired) return;
    entry.retired = true;
    this.clearIdleTimer(entry);

    const pool = this.reusable.get(entry.caller.upstreamName);
    if (pool?.get(entry.key) === entry) pool.delete(entry.key);

    if (entry.leases === 0) this.close(entry);
  }

  private close(entry: PoolEntry): void {
    if (entry.closing) return;
    entry.closing = true;
    this.open.get(entry.caller.upstreamName)?.delete(entry);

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
