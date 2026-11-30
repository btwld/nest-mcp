import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpstreamClientPool } from './upstream-client-pool';
import type { ResolvedUpstreamCaller, UpstreamCallerPoolLimits } from './upstream-credentials';

interface FakeClient {
  id: number;
  caller: ResolvedUpstreamCaller;
  onclose?: () => void;
}

const asFake = (client: Client) => client as unknown as FakeClient;

function caller(
  principal: string,
  token = `token-${principal}`,
  upstreamName = 'crm',
): ResolvedUpstreamCaller {
  return {
    upstreamName,
    principal,
    credentials: { headers: { Authorization: `Bearer ${token}` } },
    // The pool compares fingerprints; the real digest is covered by the credentials spec.
    fingerprint: token,
  };
}

describe('UpstreamClientPool', () => {
  let limits: Record<string, UpstreamCallerPoolLimits>;
  let connect: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;
  let pool: UpstreamClientPool;
  let nextId: number;

  /** Clients the pool asked to close, by id. */
  const closedIds = () => close.mock.calls.map(([client]) => asFake(client).id);
  /** Let the pool's pending promise callbacks run. */
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    nextId = 0;
    limits = { crm: { maxSize: 3, idleTimeoutMs: 1000 } };
    connect = vi.fn(async (resolved: ResolvedUpstreamCaller) => ({
      id: ++nextId,
      caller: resolved,
    }));
    close = vi.fn().mockResolvedValue(undefined);
    pool = new UpstreamClientPool({
      connect: connect as never,
      close: close as never,
      limits: (upstreamName) => limits[upstreamName] ?? { maxSize: 3, idleTimeoutMs: 1000 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('keying', () => {
    it('opens nothing until a caller asks for a connection', () => {
      expect(connect).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(0);
    });

    it('gives each principal its own connection', async () => {
      const alice = await pool.acquire(caller('alice'));
      const bob = await pool.acquire(caller('bob'));

      expect(alice.client).not.toBe(bob.client);
      expect(asFake(alice.client).caller.principal).toBe('alice');
      expect(asFake(bob.client).caller.principal).toBe('bob');
      expect(connect).toHaveBeenCalledTimes(2);
      expect(pool.size('crm')).toBe(2);
    });

    it('keeps the same principal apart per upstream', async () => {
      const onCrm = await pool.acquire(caller('alice', 'token', 'crm'));
      const onErp = await pool.acquire(caller('alice', 'token', 'erp'));

      expect(onCrm.client).not.toBe(onErp.client);
      expect(pool.size('crm')).toBe(1);
      expect(pool.size('erp')).toBe(1);
    });
  });

  describe('reuse', () => {
    it('hands the pooled connection to later calls of the same principal', async () => {
      const first = await pool.acquire(caller('alice'));
      first.release();
      const second = await pool.acquire(caller('alice'));

      expect(second.client).toBe(first.client);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
    });

    it('shares one connection attempt between concurrent calls', async () => {
      const [first, second] = await Promise.all([
        pool.acquire(caller('alice')),
        pool.acquire(caller('alice')),
      ]);

      expect(first.client).toBe(second.client);
      expect(connect).toHaveBeenCalledTimes(1);
    });

    it('opens a separate connection when the credentials of a principal differ', async () => {
      const first = await pool.acquire(caller('alice', 'old-token'));
      first.release();

      const second = await pool.acquire(caller('alice', 'new-token'));
      second.release();
      await flush();

      expect(second.client).not.toBe(first.client);
      expect(asFake(second.client).caller.fingerprint).toBe('new-token');
      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(2);
    });

    it('never hands a connection to a call with other credentials', async () => {
      const first = await pool.acquire(caller('alice', 'token-one'));
      const second = await pool.acquire(caller('alice', 'token-two'));
      first.release();
      second.release();

      const again = await Promise.all([
        pool.acquire(caller('alice', 'token-two')),
        pool.acquire(caller('alice', 'token-one')),
      ]);

      expect(again[0].client).toBe(second.client);
      expect(again[1].client).toBe(first.client);
      expect(connect).toHaveBeenCalledTimes(2);
    });

    it('closes the connection of superseded credentials once it has been idle', async () => {
      const old = await pool.acquire(caller('alice', 'old-token'));
      old.release();
      await vi.advanceTimersByTimeAsync(600);
      const current = await pool.acquire(caller('alice', 'new-token'));

      await vi.advanceTimersByTimeAsync(400);

      expect(closedIds()).toEqual([asFake(old.client).id]);
      expect(pool.size('crm')).toBe(1);
      current.release();
    });
  });

  describe('idle eviction', () => {
    it('closes a connection that stayed unused for idleTimeoutMs', async () => {
      const lease = await pool.acquire(caller('alice'));
      lease.release();

      await vi.advanceTimersByTimeAsync(999);
      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(closedIds()).toEqual([asFake(lease.client).id]);
      expect(pool.size('crm')).toBe(0);
    });

    it('opens a new connection after the idle one was evicted', async () => {
      const first = await pool.acquire(caller('alice'));
      first.release();
      await vi.advanceTimersByTimeAsync(1000);

      const second = await pool.acquire(caller('alice'));

      expect(second.client).not.toBe(first.client);
      expect(connect).toHaveBeenCalledTimes(2);
    });

    it('restarts the idle period on every use', async () => {
      const first = await pool.acquire(caller('alice'));
      first.release();
      await vi.advanceTimersByTimeAsync(900);

      const second = await pool.acquire(caller('alice'));
      second.release();
      await vi.advanceTimersByTimeAsync(900);

      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('never evicts a connection while a call is running on it', async () => {
      const lease = await pool.acquire(caller('alice'));

      await vi.advanceTimersByTimeAsync(60_000);

      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(1);
      lease.release();
    });

    it('waits for the last of several concurrent calls', async () => {
      const first = await pool.acquire(caller('alice'));
      const second = await pool.acquire(caller('alice'));

      first.release();
      await vi.advanceTimersByTimeAsync(5000);
      expect(close).not.toHaveBeenCalled();

      second.release();
      await vi.advanceTimersByTimeAsync(1000);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('closes the connection right after the call when idleTimeoutMs is 0', async () => {
      limits.crm = { maxSize: 3, idleTimeoutMs: 0 };

      const lease = await pool.acquire(caller('alice'));
      lease.release();
      await flush();

      expect(closedIds()).toEqual([asFake(lease.client).id]);
      expect(pool.size('crm')).toBe(0);
    });

    it('keeps idle connections open with an infinite idleTimeoutMs', async () => {
      limits.crm = { maxSize: 3, idleTimeoutMs: Number.POSITIVE_INFINITY };

      const lease = await pool.acquire(caller('alice'));
      lease.release();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(1);
    });
  });

  describe('size cap', () => {
    it('evicts the least recently used idle connection when the upstream is full', async () => {
      const alice = await pool.acquire(caller('alice'));
      const bob = await pool.acquire(caller('bob'));
      const carol = await pool.acquire(caller('carol'));
      alice.release();
      bob.release();
      carol.release();
      // Alice becomes the most recently used again.
      (await pool.acquire(caller('alice'))).release();

      await pool.acquire(caller('dave'));
      await flush();

      expect(closedIds()).toEqual([asFake(bob.client).id]);
      expect(pool.size('crm')).toBe(3);
    });

    it('skips connections with a running call when choosing what to evict', async () => {
      const alice = await pool.acquire(caller('alice'));
      const bob = await pool.acquire(caller('bob'));
      const carol = await pool.acquire(caller('carol'));
      bob.release();

      await pool.acquire(caller('dave'));
      await flush();

      expect(closedIds()).toEqual([asFake(bob.client).id]);
      alice.release();
      carol.release();
    });

    it('refuses a new principal when every connection is in use', async () => {
      await pool.acquire(caller('alice'));
      await pool.acquire(caller('bob'));
      await pool.acquire(caller('carol'));

      await expect(pool.acquire(caller('dave'))).rejects.toThrow(
        'All 3 per-caller connections to upstream "crm" are in use; raise "callerPool.maxSize" or retry later',
      );
      expect(connect).toHaveBeenCalledTimes(3);
      expect(pool.size('crm')).toBe(3);
    });

    it('still serves a pooled principal when the upstream is full', async () => {
      const alice = await pool.acquire(caller('alice'));
      await pool.acquire(caller('bob'));
      await pool.acquire(caller('carol'));

      const again = await pool.acquire(caller('alice'));

      expect(again.client).toBe(alice.client);
    });

    it('counts a discarded connection until its running calls finish', async () => {
      limits.crm = { maxSize: 1, idleTimeoutMs: 1000 };
      const failed = await pool.acquire(caller('alice'));
      const running = await pool.acquire(caller('alice'));
      failed.release({ discard: true });

      await expect(pool.acquire(caller('bob'))).rejects.toThrow(
        'All 1 per-caller connections to upstream "crm" are in use',
      );
      expect(connect).toHaveBeenCalledTimes(1);

      running.release();
      await expect(pool.acquire(caller('bob'))).resolves.toBeDefined();
    });

    it('never opens more than maxSize connections, whatever the credentials', async () => {
      const leases = [];
      for (let index = 0; index < 10; index++) {
        const lease = await pool.acquire(caller('alice', `token-${index}`)).catch(() => undefined);
        if (lease) leases.push(lease);
        expect(pool.size('crm')).toBeLessThanOrEqual(3);
      }

      expect(leases).toHaveLength(3);
      expect(connect).toHaveBeenCalledTimes(3);
    });

    describe('while connections are closing', () => {
      /** Clients that were connected and whose close has not finished yet. */
      let existing: Set<number>;
      let mostExisting: number;

      beforeEach(() => {
        existing = new Set();
        mostExisting = 0;
        limits.crm = { maxSize: 1, idleTimeoutMs: 1000 };
        connect.mockImplementation(async (resolved: ResolvedUpstreamCaller) => {
          const id = ++nextId;
          existing.add(id);
          mostExisting = Math.max(mostExisting, existing.size);
          return { id, caller: resolved };
        });
        // Ending the upstream session takes a while.
        close.mockImplementation(
          (client: Client) =>
            new Promise<void>((resolve) => {
              setTimeout(() => {
                existing.delete(asFake(client).id);
                resolve();
              }, 50);
            }),
        );
      });

      it('keeps counting a connection until it has finished closing', async () => {
        for (let index = 0; index < 10; index++) {
          const acquiring = pool.acquire(caller('alice', `token-${index}`));
          await vi.advanceTimersByTimeAsync(50);
          (await acquiring).release();
        }

        expect(connect).toHaveBeenCalledTimes(10);
        expect(mostExisting).toBe(1);
      });

      it('makes a new caller wait for the evicted connection to be gone', async () => {
        (await pool.acquire(caller('alice'))).release();

        let acquired = false;
        const acquiring = pool.acquire(caller('bob')).then((lease) => {
          acquired = true;
          return lease;
        });
        await vi.advanceTimersByTimeAsync(49);
        expect(acquired).toBe(false);
        expect(connect).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        expect(asFake((await acquiring).client).caller.principal).toBe('bob');
        expect(mostExisting).toBe(1);
      });

      it('closes only as many idle connections as there are waiting callers', async () => {
        limits.crm = { maxSize: 3, idleTimeoutMs: 1000 };
        for (const principal of ['alice', 'bob', 'carol']) {
          (await pool.acquire(caller(principal))).release();
        }

        const acquiring = Promise.all([pool.acquire(caller('dave')), pool.acquire(caller('erin'))]);
        await vi.advanceTimersByTimeAsync(100);
        await acquiring;

        expect(close).toHaveBeenCalledTimes(2);
        expect(mostExisting).toBe(3);
        // Carol, the most recently used, kept her connection.
        const again = await pool.acquire(caller('carol'));
        expect(asFake(again.client).id).toBe(3);
      });

      it('serves a pooled caller without waiting', async () => {
        const lease = await pool.acquire(caller('alice'));
        lease.release();

        const again = await pool.acquire(caller('alice'));

        expect(again.client).toBe(lease.client);
        expect(close).not.toHaveBeenCalled();
      });

      it('refuses a waiting caller when the pool shuts down', async () => {
        (await pool.acquire(caller('alice'))).release();
        const failure = pool.acquire(caller('bob')).catch((error: unknown) => error);

        const closing = pool.closeAll();
        await vi.advanceTimersByTimeAsync(50);
        await closing;

        expect(await failure).toEqual(new Error('The connection pool of upstream "crm" is closed'));
        expect(connect).toHaveBeenCalledTimes(1);
        expect(existing.size).toBe(0);
      });
    });

    it('counts each upstream on its own', async () => {
      limits.erp = { maxSize: 1, idleTimeoutMs: 1000 };
      await pool.acquire(caller('alice', 'token', 'crm'));
      await pool.acquire(caller('bob', 'token', 'crm'));
      await pool.acquire(caller('carol', 'token', 'crm'));

      await expect(pool.acquire(caller('alice', 'token', 'erp'))).resolves.toBeDefined();
      await expect(pool.acquire(caller('bob', 'token', 'erp'))).rejects.toThrow(
        'All 1 per-caller connections to upstream "erp" are in use',
      );
    });
  });

  describe('release', () => {
    it('closes a discarded connection and reconnects on the next call', async () => {
      const failed = await pool.acquire(caller('alice'));
      failed.release({ discard: true });
      await flush();

      expect(closedIds()).toEqual([asFake(failed.client).id]);
      expect(pool.size('crm')).toBe(0);

      const fresh = await pool.acquire(caller('alice'));
      expect(fresh.client).not.toBe(failed.client);
    });

    it('closes a discarded connection only after its other calls finish', async () => {
      const failed = await pool.acquire(caller('alice'));
      const running = await pool.acquire(caller('alice'));

      failed.release({ discard: true });
      await flush();
      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(1);

      // It is no longer handed out: the next call gets a new connection.
      const fresh = await pool.acquire(caller('alice'));
      expect(fresh.client).not.toBe(running.client);

      running.release();
      await flush();
      expect(closedIds()).toEqual([asFake(running.client).id]);
      expect(pool.size('crm')).toBe(1);
    });

    it('ignores a second release of the same lease', async () => {
      const first = await pool.acquire(caller('alice'));
      const second = await pool.acquire(caller('alice'));

      first.release();
      first.release();
      await vi.advanceTimersByTimeAsync(5000);

      // The second call is still running, so the connection must stay open.
      expect(close).not.toHaveBeenCalled();
      second.release();
    });

    it('drops a connection that closes on its own', async () => {
      const lease = await pool.acquire(caller('alice'));
      lease.release();

      asFake(lease.client).onclose?.();
      await flush();

      expect(pool.size('crm')).toBe(0);
      const fresh = await pool.acquire(caller('alice'));
      expect(fresh.client).not.toBe(lease.client);
    });
  });

  describe('connection failures', () => {
    it('rejects the call and keeps nothing in the pool', async () => {
      connect.mockRejectedValueOnce(new Error('HTTP 401'));

      await expect(pool.acquire(caller('alice'))).rejects.toThrow('HTTP 401');

      expect(pool.size('crm')).toBe(0);
      expect(close).not.toHaveBeenCalled();
    });

    it('tries again on the next call', async () => {
      connect.mockRejectedValueOnce(new Error('HTTP 401'));
      await expect(pool.acquire(caller('alice'))).rejects.toThrow('HTTP 401');

      const lease = await pool.acquire(caller('alice'));

      expect(lease.client).toBeDefined();
      expect(connect).toHaveBeenCalledTimes(2);
    });

    it('rejects every call that waited for the failed attempt', async () => {
      connect.mockRejectedValueOnce(new Error('HTTP 401'));

      const results = await Promise.allSettled([
        pool.acquire(caller('alice')),
        pool.acquire(caller('alice')),
      ]);

      expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
      expect(connect).toHaveBeenCalledTimes(1);
    });

    it('does not hold a slot of the cap for a failed attempt', async () => {
      limits.crm = { maxSize: 1, idleTimeoutMs: 1000 };
      connect.mockRejectedValueOnce(new Error('HTTP 401'));
      await expect(pool.acquire(caller('alice'))).rejects.toThrow('HTTP 401');

      await expect(pool.acquire(caller('bob'))).resolves.toBeDefined();
    });
  });

  describe('closeUpstream', () => {
    it('closes the idle connections of that upstream only', async () => {
      const crm = await pool.acquire(caller('alice', 'token', 'crm'));
      const erp = await pool.acquire(caller('alice', 'token', 'erp'));
      crm.release();
      erp.release();

      await pool.closeUpstream('crm');

      expect(closedIds()).toEqual([asFake(crm.client).id]);
      expect(pool.size('crm')).toBe(0);
      expect(pool.size('erp')).toBe(1);
    });

    it('lets running calls finish unless forced', async () => {
      const running = await pool.acquire(caller('alice'));

      await pool.closeUpstream('crm');
      expect(close).not.toHaveBeenCalled();
      expect(pool.size('crm')).toBe(1);

      running.release();
      await flush();
      expect(close).toHaveBeenCalledTimes(1);
      expect(pool.size('crm')).toBe(0);
    });

    it('closes connections with running calls when forced', async () => {
      const running = await pool.acquire(caller('alice'));

      await pool.closeUpstream('crm', { force: true });

      expect(closedIds()).toEqual([asFake(running.client).id]);
      running.release();
      await flush();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('opens fresh connections afterwards', async () => {
      const before = await pool.acquire(caller('alice'));
      before.release();
      await pool.closeUpstream('crm');

      const after = await pool.acquire(caller('alice'));

      expect(after.client).not.toBe(before.client);
    });

    it('is a no-op for an upstream without connections', async () => {
      await expect(pool.closeUpstream('unknown')).resolves.toBeUndefined();
    });
  });

  describe('shutdown', () => {
    it('closes every connection, idle or in use', async () => {
      const idle = await pool.acquire(caller('alice'));
      idle.release();
      const running = await pool.acquire(caller('bob'));
      const other = await pool.acquire(caller('alice', 'token', 'erp'));

      await pool.closeAll();

      expect(closedIds().sort()).toEqual(
        [asFake(idle.client).id, asFake(running.client).id, asFake(other.client).id].sort(),
      );
      expect(pool.size('crm')).toBe(0);
      expect(pool.size('erp')).toBe(0);
    });

    it('closes a discarded connection that still has a running call', async () => {
      const failed = await pool.acquire(caller('alice'));
      const running = await pool.acquire(caller('alice'));
      failed.release({ discard: true });

      await pool.closeAll();

      expect(closedIds()).toEqual([asFake(running.client).id]);
      expect(pool.size('crm')).toBe(0);
    });

    it('waits for the connections to close', async () => {
      let finishClose: () => void = () => undefined;
      close.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishClose = resolve;
          }),
      );
      (await pool.acquire(caller('alice'))).release();

      let done = false;
      const closing = pool.closeAll().then(() => {
        done = true;
      });
      await flush();
      expect(done).toBe(false);

      finishClose();
      await closing;
      expect(done).toBe(true);
    });

    it('cancels the idle timers', async () => {
      (await pool.acquire(caller('alice'))).release();

      await pool.closeAll();
      await vi.advanceTimersByTimeAsync(5000);

      expect(close).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('closes a connection that was still being opened', async () => {
      let finishConnect: (client: FakeClient) => void = () => undefined;
      connect.mockImplementationOnce(
        (resolved: ResolvedUpstreamCaller) =>
          new Promise<FakeClient>((resolve) => {
            finishConnect = (client) => resolve({ ...client, caller: resolved });
          }),
      );
      const pending = pool.acquire(caller('alice'));
      const failure = pending.catch((error: unknown) => error);

      const closing = pool.closeAll();
      finishConnect({ id: 99, caller: caller('alice') });
      await closing;

      expect(closedIds()).toEqual([99]);
      expect(await failure).toEqual(new Error('The connection to upstream "crm" was closed'));
    });

    it('refuses calls after shutdown', async () => {
      await pool.closeAll();

      await expect(pool.acquire(caller('alice'))).rejects.toThrow(
        'The connection pool of upstream "crm" is closed',
      );
      expect(connect).not.toHaveBeenCalled();
    });
  });
});
