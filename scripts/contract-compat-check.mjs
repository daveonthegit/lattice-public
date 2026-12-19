#!/usr/bin/env node
// Repeatable local compatibility checker for lattice-project/1.
// Zero external dependencies so both Lattice and any consumer repo can run the
// exact same validation against contracts/lattice-project-1.schema.json and
// contracts/fixtures/lattice-project-1.fixtures.json.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const DEFAULT_SCHEMA = path.join(REPO_ROOT, "contracts", "lattice-project-1.schema.json");
const DEFAULT_FIXTURES = path.join(
  REPO_ROOT,
  "contracts",
  "fixtures",
  "lattice-project-1.fixtures.json",
);

function resolveRef(rootSchema, ref) {
  if (!ref.startsWith("#/")) {
    throw new Error(`Unsupported external $ref: ${ref}`);
  }
  const parts = ref.slice(2).split("/");
  let cur = rootSchema;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || !(part in cur)) {
      throw new Error(`Unresolvable $ref: ${ref}`);
    }
    cur = cur[part];
  }
  return cur;
}

/**
 * Minimal, strict JSON Schema Draft 2020-12 validator covering the subset used
 * by contracts/lattice-project-1.schema.json: $ref, type, const, enum, oneOf,
 * required, properties, additionalProperties, items, minItems, maxItems,
 * minLength, maxLength, minimum, maximum, pattern.
 */
export function validateAgainstSchema(rootSchema, schema, value, loc = "$") {
  const errors = [];
  if (schema.$ref) {
    return validateAgainstSchema(rootSchema, resolveRef(rootSchema, schema.$ref), value, loc);
  }
  if (schema.const !== undefined) {
    if (value !== schema.const) {
      errors.push(`${loc}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    }
    return errors;
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(
      (sub) => validateAgainstSchema(rootSchema, sub, value, loc).length === 0,
    );
    if (matches.length !== 1) {
      errors.push(`${loc}: value did not match exactly one branch of oneOf`);
    }
    return errors;
  }
  if (schema.enum) {
    if (!schema.enum.includes(value)) {
      errors.push(`${loc}: ${JSON.stringify(value)} is not in enum [${schema.enum.join(", ")}]`);
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matchesType = types.some((t) => {
      if (t === "null") return value === null;
      if (t === "array") return Array.isArray(value);
      if (t === "integer") return typeof value === "number" && Number.isInteger(value);
      if (t === "number") return typeof value === "number" && Number.isFinite(value);
      if (t === "object") return Boolean(value) && typeof value === "object" && !Array.isArray(value);
      return typeof value === t;
    });
    if (!matchesType) {
      errors.push(`${loc}: expected type ${types.join("|")}, got ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`);
      return errors;
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${loc}: string shorter than minLength ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${loc}: string longer than maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${loc}: string ${JSON.stringify(value)} does not match /${schema.pattern}/`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${loc}: number ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${loc}: number ${value} > maximum ${schema.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${loc}: array shorter than minItems ${schema.minItems}`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${loc}: array longer than maxItems ${schema.maxItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        errors.push(...validateAgainstSchema(rootSchema, schema.items, value[i], `${loc}[${i}]`));
      }
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value;
    for (const reqKey of schema.required ?? []) {
      if (!(reqKey in obj)) {
        errors.push(`${loc}: missing required property '${reqKey}'`);
      }
    }
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) {
        errors.push(...validateAgainstSchema(rootSchema, props[k], v, `${loc}.${k}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${loc}.${k}: unsupported additional property`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(
          ...validateAgainstSchema(rootSchema, schema.additionalProperties, v, `${loc}.${k}`),
        );
      }
    }
  }
  return errors;
}

export function validateFixturePack(schema, fixtures) {
  const errors = [];
  if (fixtures.contract !== "lattice-project/1") {
    errors.push(`fixtures.contract expected 'lattice-project/1', got ${JSON.stringify(fixtures.contract)}`);
  }
  if (!fixtures.fixtureRevision || typeof fixtures.fixtureRevision !== "string") {
    errors.push("fixtures.fixtureRevision must be a non-empty string");
  }
  if (!Array.isArray(fixtures.cases) || fixtures.cases.length === 0) {
    errors.push("fixtures.cases must be a non-empty array");
    return errors;
  }

  const seenIds = new Set();
  for (const c of fixtures.cases) {
    if (!c.id || seenIds.has(c.id)) {
      errors.push(`duplicate or missing case id: ${c.id}`);
      continue;
    }
    seenIds.add(c.id);

    if (c.request?.schemaDef) {
      const def = schema.$defs?.[c.request.schemaDef];
      if (!def) {
        errors.push(`case ${c.id}: unknown request.schemaDef '${c.request.schemaDef}'`);
      } else {
        const bodyForValidation = JSON.parse(
          JSON.stringify(c.request.body ?? {}).replace(/"\$[A-Za-z0-9_]+"/g, '"w7k2p"'),
        );
        errors.push(
          ...validateAgainstSchema(
            schema,
            def,
            bodyForValidation,
            `case:${c.id}.request.body`,
          ),
        );
      }
    }
    if (c.expect?.schemaDef && c.expect.schemaDef === "ErrorResponse" && c.expect.bodyMatch) {
      const def = schema.$defs?.[c.expect.schemaDef];
      if (!def) {
        errors.push(`case ${c.id}: unknown expect.schemaDef '${c.expect.schemaDef}'`);
      } else {
        errors.push(
          ...validateAgainstSchema(
            schema,
            def,
            c.expect.bodyMatch,
            `case:${c.id}.expect.bodyMatch`,
          ),
        );
      }
    }
  }
  return errors;
}

/**
 * Negative proof: verifies that incompatible contract drift deterministically fails
 * schema & fixture validation.
 */
export function runNegativeDriftProofs(schema) {
  const driftCases = [
    {
      name: "unsupported field in CreateItemRequest",
      def: "CreateItemRequest",
      sample: { projectId: "chapter-launch", title: "Task", unexpectedExtra: true },
    },
    {
      name: "unsupported field in ProjectVision",
      def: "UpdateVisionRequest",
      sample: { projectId: "chapter-launch", vision: { summary: "ok", secretNote: "drift" } },
    },
    {
      name: "incompatible schemaVersion in SyncProjectPayload",
      def: "SyncProjectPayload",
      sample: { schemaVersion: "lattice-project/2", project: { projectId: "a", name: "A" } },
    },
    {
      name: "unrecognized error enum in ErrorResponse",
      def: "ErrorResponse",
      sample: { ok: false, error: "invented_uncontracted_error" },
    },
    {
      name: "missing required capability flag in CapabilitiesResponse",
      def: "CapabilitiesResponse",
      sample: {
        ok: true,
        contract: "lattice-project/1",
        supportedContracts: ["lattice-project/1"],
        schemaRevision: "1.1.0",
        capabilities: { vision: true },
        endpoints: {},
        enums: {
          projectStatus: ["active"],
          milestoneStatus: ["planned"],
          itemState: ["ready"],
          priority: [0],
          participationStatus: ["active_in_lattice"],
        },
      },
    },
  ];

  const failures = [];
  for (const dc of driftCases) {
    const errs = validateAgainstSchema(schema, schema.$defs[dc.def], dc.sample, dc.name);
    if (errs.length === 0) {
      failures.push(`NEGATIVE PROOF FAILED: drift case '${dc.name}' unexpectedly passed`);
    }
  }
  return { count: driftCases.length, failures };
}

function parseArgs(argv) {
  const opts = { schema: DEFAULT_SCHEMA, fixtures: DEFAULT_FIXTURES };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--schema") opts.schema = path.resolve(argv[++i]);
    else if (argv[i] === "--fixtures") opts.fixtures = path.resolve(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") {
      console.log("usage: contract-compat-check.mjs [--schema <file>] [--fixtures <file>]");
      process.exit(0);
    } else {
      console.error(`contract-compat-check: unknown option ${argv[i]}`);
      process.exit(2);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const schema = JSON.parse(fs.readFileSync(opts.schema, "utf8"));
  const fixtures = JSON.parse(fs.readFileSync(opts.fixtures, "utf8"));

  const errors = validateFixturePack(schema, fixtures);
  const neg = runNegativeDriftProofs(schema);
  errors.push(...neg.failures);

  if (errors.length > 0) {
    console.error(`contract-compat-check FAILED (${errors.length} issue(s)):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(
    `contract-compat-check OK (contract=${fixtures.contract}, schemaRevision=${fixtures.schemaRevision}, fixtureRevision=${fixtures.fixtureRevision}, cases=${fixtures.cases.length}, negativeDriftProofs=${neg.count})`,
  );
}
