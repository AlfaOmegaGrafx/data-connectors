// Copyright The PDP-Connect Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import test from "node:test";

interface JsonSchema {
	type?: string | string[];
	x_pdpp_role?: string;
	x_pdpp_type?: string;
	x_pdpp_currency?: string;
	x_pdpp_currency_field?: string;
}

interface ManifestStream {
	name?: string;
	schema?: {
		properties?: Record<string, JsonSchema>;
	};
}

interface ConnectorManifest {
	connector_key?: string;
	streams?: ManifestStream[];
}

import {
	manifestPath as MANIFEST_PATH,
	manifestFileNames,
} from "./connector-paths.ts";

const FIELD_ROLES = new Set([
	"primary-title",
	"secondary",
	"event-time",
	"actor",
	"amount",
	"media",
]);
const STRING_ROLES = new Set(["primary-title", "secondary", "actor", "media"]);
const CURRENCY_UNITS = new Set([
	"currency_minor_units",
	"currency_milliunits",
	"currency_major_units",
]);
const UNDENOMINATED_AMOUNTS = new Set([
	"amazon.orders.order_total_cents", // Orders carry formatted text, with no ISO field.
	"ynab.transactions.amount", // The currency is on the related budget.
]);

// These snapshots have no field that belongs in a presentation slot.
const ROLELESS_STREAMS = new Set([
	"chase.balances",
	"reddit.submitted_stats",
	"reddit.comments_stats",
	"reddit.upvoted_stats",
	"reddit.downvoted_stats",
	"reddit.hidden_stats",
	"slack.dm_read_states",
]);

function schemaTypes(schema: JsonSchema): string[] {
	const { type } = schema;
	if (typeof type === "string") {
		return [type];
	}
	if (Array.isArray(type)) {
		return type.filter((entry): entry is string => typeof entry === "string");
	}
	return [];
}

function manifestFiles(): string[] {
	return manifestFileNames()
		.filter((name) => name.endsWith(".json"))
		.sort();
}

function readManifest(file: string): ConnectorManifest {
	return JSON.parse(
		readFileSync(MANIFEST_PATH(file.replace(/\.json$/, "")), "utf8"),
	) as ConnectorManifest;
}

test("connector manifest streams declare presentation roles for model and UI surfaces", () => {
	const violations: string[] = [];
	const rolelessStreams = new Set(ROLELESS_STREAMS);

	for (const file of manifestFiles()) {
		const manifest = readManifest(file);
		const connectorKey = manifest.connector_key ?? file.replace(/\.json$/, "");

		for (const stream of manifest.streams ?? []) {
			const streamName = stream.name ?? "<unnamed>";
			const roleEntries = Object.entries(
				stream.schema?.properties ?? {},
			).flatMap(([field, schema]) => {
				const role = schema.x_pdpp_role;
				return typeof role === "string" && role.length > 0
					? [{ field, role }]
					: [];
			});

			if (roleEntries.length === 0) {
				const streamKey = `${connectorKey}.${streamName}`;
				if (!rolelessStreams.delete(streamKey)) {
					violations.push(
						`${streamKey}: no schema.properties[field].x_pdpp_role declarations`,
					);
				}
				continue;
			}

			for (const { field, role } of roleEntries) {
				if (!FIELD_ROLES.has(role)) {
					violations.push(
						`${connectorKey}.${streamName}.${field}: unknown x_pdpp_role="${role}"`,
					);
				}
				const types = schemaTypes(stream.schema?.properties?.[field] ?? {});
				const stringCompatible =
					types.includes("string") ||
					(role === "actor" && types.includes("array"));
				if (STRING_ROLES.has(role) && !stringCompatible) {
					violations.push(
						`${connectorKey}.${streamName}.${field}: x_pdpp_role="${role}" requires a string field`,
					);
				}
			}

			const primaryTitleCount = roleEntries.filter(
				({ role }) => role === "primary-title",
			).length;
			if (primaryTitleCount > 1) {
				violations.push(
					`${connectorKey}.${streamName}: declares ${primaryTitleCount} primary-title fields`,
				);
			}
		}
	}

	for (const key of rolelessStreams) {
		violations.push(`${key}: remove the stale roleless-stream exception`);
	}
	assert.deepEqual(violations, []);
});

test("headline amounts declare their currency unit and how to find their currency", () => {
	const violations: string[] = [];

	for (const file of manifestFiles()) {
		const manifest = readManifest(file);
		const connectorKey = manifest.connector_key ?? file.replace(/\.json$/, "");
		for (const stream of manifest.streams ?? []) {
			const properties = stream.schema?.properties ?? {};
			for (const [field, schema] of Object.entries(properties)) {
				if (schema.x_pdpp_role !== "amount") continue;

				const key = `${connectorKey}.${stream.name}.${field}`;
				const {
					x_pdpp_type: unit,
					x_pdpp_currency: currency,
					x_pdpp_currency_field: currencyField,
				} = schema;
				if (unit === undefined || !CURRENCY_UNITS.has(unit)) {
					violations.push(`${key}: missing or unknown currency unit`);
				}

				if (currency !== undefined && currencyField !== undefined) {
					violations.push(`${key}: declare only one currency source`);
				} else if (currency !== undefined) {
					if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
						violations.push(
							`${key}: expected a three-letter ISO currency code`,
						);
					}
				} else if (currencyField !== undefined) {
					if (
						typeof currencyField !== "string" ||
						currencyField === field ||
						!Object.hasOwn(properties, currencyField) ||
						!schemaTypes(properties[currencyField] ?? {}).includes("string")
					) {
						violations.push(
							`${key}: currency field must name a sibling string field`,
						);
					}
				} else if (!UNDENOMINATED_AMOUNTS.has(key)) {
					violations.push(`${key}: missing currency or currency field`);
				}
			}
		}
	}

	assert.equal(violations.length, 0, violations.join("\n"));
});
