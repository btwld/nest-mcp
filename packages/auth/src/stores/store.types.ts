export type MaybePromise<T> = T | PromiseLike<T>;

export interface McpOAuthStoreWriteOptions {
	/** Mandatory TTL, passed at write so a Redis adapter maps to `SET k v EX ttl`. */
	readonly ttlSeconds: number;
	/**
	 * Optional secondary-index tag for the record. Stores that implement
	 * {@link McpOAuthIndexedStore} keep it beside the value so
	 * `listByIndex(tag)` finds the record; other stores ignore it. Tags are
	 * opaque strings built by the proxy (the grant index tag is a hash, never a
	 * subject in clear). Every write of a key carries its tag again; a write
	 * without one clears it.
	 */
	readonly index?: string;
}

/** A live record returned by {@link McpOAuthIndexedStore.listByIndex}. */
export interface McpOAuthStoreEntry {
	readonly key: string;
	readonly value: string;
}

/**
 * Storage contract for OAuth artifacts (authorization transactions, codes,
 * grants, refresh handles, consent records, CIMD cache entries).
 *
 * Values are already-serialized (and, when configured, already-encrypted)
 * strings. Every operation maps onto a single Redis primitive so a
 * distributed adapter needs no API change: `get`→GET, `set`→SET EX,
 * `setIfAbsent`→SET NX EX, `take`→GETDEL, `delete`→DEL. There are no
 * scan operations; the one listing need (grants per subject) is the separate,
 * optional {@link McpOAuthIndexedStore} face.
 *
 * `take` is REQUIRED and must be atomic: single-use artifacts (authorization
 * codes, refresh handles) rely on exactly-once redemption. Implementations
 * must never degrade `take` to a get-then-delete.
 */
export interface McpOAuthStore {
	get(key: string): Promise<string | undefined>;
	set(key: string, value: string, options: McpOAuthStoreWriteOptions): Promise<void>;
	/** Returns false when the key already exists. Backs single-use tombstones. */
	setIfAbsent(key: string, value: string, options: McpOAuthStoreWriteOptions): Promise<boolean>;
	/** Atomically read and delete. Returns undefined for missing or expired keys. */
	take(key: string): Promise<string | undefined>;
	delete(key: string): Promise<void>;
}

/**
 * Optional listing face of a store: records written with an `index` tag can be
 * listed by that tag. The proxy uses it to list and revoke the grants of one
 * subject (`McpOAuthProxy.listGrants`); everything else works without it.
 *
 * A distributed adapter maps it onto a secondary index: a Redis set per tag
 * (`SADD` on write, `SMEMBERS` then `MGET` on list, dropping members whose key
 * has expired), or an indexed column or field in a database. Expired records
 * must never be returned, and a deleted or taken record must disappear from
 * its tag's listing.
 */
export interface McpOAuthIndexedStore extends McpOAuthStore {
	/** Live records whose last write carried `index`, in no particular order. */
	listByIndex(index: string): Promise<readonly McpOAuthStoreEntry[]>;
}

/** Whether `store` implements the optional {@link McpOAuthIndexedStore} face. */
export function isMcpOAuthIndexedStore(store: McpOAuthStore): store is McpOAuthIndexedStore {
	return typeof Reflect.get(store, "listByIndex") === "function";
}

/** Optional local-store maintenance face; distributed stores expire natively. */
export interface McpOAuthStoreMaintenance {
	sweep(): Promise<void>;
}
