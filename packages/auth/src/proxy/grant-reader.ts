import type { McpOAuthIndexedStore } from "../stores/store.types.ts";
import { decodeRecord, grantIndexTag, issuerFingerprint, recordKey } from "./records.ts";
import type { McpGrantRecord, McpGrantUsedRecord } from "./records.ts";

/** How long a grant lasts unless `ttl.grantSeconds` says otherwise. */
export const DEFAULT_GRANT_SECONDS = 2_592_000;

/** A live grant, as {@link McpOAuthGrantReader.listGrants} returns it. Never carries token material. */
export interface McpOAuthGrantSummary {
	readonly grantId: string;
	readonly clientId: string;
	/** The client name shown on the consent screen; absent for grants made before it was recorded. */
	readonly clientName?: string;
	/** The access-token subject (`sub`). */
	readonly subject: string;
	readonly tenantId?: string;
	readonly resource: string;
	readonly scope: readonly string[];
	/** When the user approved the client (epoch ms). */
	readonly createdAt: number;
	/** When the grant ends unless revoked first (epoch ms). */
	readonly expiresAt: number;
	/** When tokens were last issued for the grant (code exchange or refresh), epoch ms. */
	readonly lastUsedAt?: number;
}

export interface McpOAuthGrantReaderOptions {
	/** The `issuer` of the proxy that wrote the grants. */
	readonly issuer: string;
	/** The proxy's token store (its `tokenStore`, or `stateStore` without one). Only read. */
	readonly tokenStore: Pick<McpOAuthIndexedStore, "get" | "listByIndex">;
	/**
	 * The proxy's `ttl.grantSeconds`, for grants written before they recorded
	 * their own expiry. Defaults to the proxy's default.
	 */
	readonly grantSeconds?: number;
	readonly now?: () => number;
}

/**
 * Reads the grants an `McpOAuthProxy` wrote, without what the proxy needs to
 * issue tokens: no signing keys, no secrets, no sign-in. For a process that
 * only has to know whether a client still holds a user's grant, such as a
 * worker that delivers events on the client's behalf.
 */
export class McpOAuthGrantReader {
	readonly #issuerFp: string;
	readonly #tokenStore: Pick<McpOAuthIndexedStore, "get" | "listByIndex">;
	readonly #grantSeconds: number;
	readonly #now: () => number;

	constructor(options: McpOAuthGrantReaderOptions) {
		this.#issuerFp = issuerFingerprint(options.issuer.replace(/\/$/, ""));
		this.#tokenStore = options.tokenStore;
		this.#grantSeconds = options.grantSeconds ?? DEFAULT_GRANT_SECONDS;
		this.#now = options.now ?? Date.now;
	}

	/**
	 * The live grants of one subject — the `sub` of the access tokens they
	 * issue — newest first. Grants written before the index existed are not
	 * listed. Store faults propagate.
	 */
	async listGrants(subject: string): Promise<readonly McpOAuthGrantSummary[]> {
		const prefix = recordKey(this.#issuerFp, "grant", "");
		const entries = await this.#tokenStore.listByIndex(grantIndexTag(this.#issuerFp, subject));
		const grants = entries
			.filter((entry) => entry.key.startsWith(prefix))
			.map((entry) => decodeRecord<McpGrantRecord>(entry.value))
			.filter(
				(grant): grant is McpGrantRecord =>
					grant !== undefined &&
					grant.subject === subject &&
					grantExpiry(grant, this.#grantSeconds) > this.#now(),
			);
		const summaries = await Promise.all(
			grants.map(async (grant) => {
				const used = decodeRecord<McpGrantUsedRecord>(
					await this.#tokenStore.get(recordKey(this.#issuerFp, "grant-used", grant.grantId)),
				);
				return Object.freeze({
					grantId: grant.grantId,
					clientId: grant.clientId,
					...(grant.clientName === undefined ? {} : { clientName: grant.clientName }),
					subject: grant.subject,
					...(grant.tenantId === undefined ? {} : { tenantId: grant.tenantId }),
					resource: grant.resource,
					scope: Object.freeze([...grant.scope]),
					createdAt: grant.createdAt,
					expiresAt: grantExpiry(grant, this.#grantSeconds),
					...(typeof used?.at === "number" ? { lastUsedAt: used.at } : {}),
				} satisfies McpOAuthGrantSummary);
			}),
		);
		return summaries.toSorted((a, b) => b.createdAt - a.createdAt);
	}
}

/** When a grant ends (epoch ms): what it recorded, or `grantSeconds` after its creation. */
export function grantExpiry(grant: McpGrantRecord, grantSeconds: number): number {
	return grant.expiresAt ?? grant.createdAt + grantSeconds * 1_000;
}
