// Compares the requests Ordis sends to the simulated Fluxer (test/fluxer/server.ts), and the answers it gets there, with Fluxer's own
// OpenAPI document. Not a test of its own: run it by hand when Fluxer changes its API.
//
//   1. Fetch Fluxer's document to a place outside this repository (it is AGPL: read it, never copy it in here):
//        gh api -H "Accept: application/vnd.github.raw" repos/fluxerapp/fluxer/contents/fluxer_api/src/api/openapi/openapi.json > <dir>/openapi.json
//   2. Record what the Fluxer tests send:
//        FLUXER_REQUEST_LOG=<dir>/requests.jsonl npx tsx --test test/fluxer/*.test.ts
//   3. Compare:
//        node test/fluxer/check-schema.mjs <dir>/openapi.json <dir>/requests.jsonl [routes]
//
// It names routes Fluxer doesn't have, bodies and queries it would refuse, fields it ignores without a word ("IGNORED BY FLUXER"), and
// simulated answers that are not shaped like the real ones ("ANSWER"). With "routes" it also lists how often each route was used.
// The admin API (src/fluxer/admin.ts) has a document of its own, fluxer_admin/openapi-admin.json in the same repository: run step 3 again
// with that one. Each document checks its own requests and counts the others. Add ?ref=<tag> to an address for the version an instance runs.
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const [, , documentFile, logFile, listRoutes] = process.argv;
if (!documentFile || !logFile) {
  console.error('usage: node test/fluxer/check-schema.mjs <openapi.json> <requests.jsonl> [routes]');
  process.exit(2);
}
/** The admin API's document is OpenAPI 3.0, with `nullable: true` for "or null" and `exclusiveMinimum: true` beside a minimum; ajv reads the newer form. */
const newer = (s) => {
  if (Array.isArray(s)) return s.map(newer);
  if (s === null || typeof s !== 'object') return s;
  const out = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, newer(v)]));
  for (const [flag, bound] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']]) {
    if (typeof out[flag] !== 'boolean') continue;
    const excluded = out[flag];
    delete out[flag];
    if (!excluded) continue;
    out[flag] = out[bound];
    delete out[bound];
  }
  if (typeof out.nullable !== 'boolean') return out;
  const { nullable, ...rest } = out;
  return nullable ? { anyOf: [rest, { type: 'null' }] } : rest;
};
const doc = newer(JSON.parse(readFileSync(documentFile, 'utf8')));

const validator = (options) => {
  const ajv = new Ajv({ strict: false, allErrors: true, logger: false, ...options });
  addFormats(ajv);
  ajv.addFormat('snowflake', { type: 'string', validate: /^\d{1,20}$/ });
  return ajv;
};
const strict = validator({ validateFormats: true });
// A query arrives as text: "50" for a number.
const loose = validator({ coerceTypes: 'array' });
const compiled = new Map();
const compile = (schema, by = strict) => {
  const key = `${by === strict ? 's' : 'l'}${JSON.stringify(schema)}`;
  if (!compiled.has(key)) compiled.set(key, by.compile({ ...schema, components: doc.components }));
  return compiled.get(key);
};
const deref = (s) => {
  while (s?.$ref) s = s.$ref.slice(2).split('/').reduce((o, k) => o[k.replaceAll('~1', '/').replaceAll('~0', '~')], doc);
  return s;
};

/** The paths of the fields in `value` that its schema doesn't name: Fluxer drops them without an error. */
function unknownFields(schema, value, path = '', out = new Set()) {
  schema = deref(schema);
  if (!schema || value === null || typeof value !== 'object') return out;
  const all = (s) => {
    s = deref(s);
    return s ? [s, ...(s.allOf ?? []).flatMap(all), ...(s.anyOf ?? []).flatMap(all), ...(s.oneOf ?? []).flatMap(all)] : [];
  };
  const parts = all(schema);
  if (Array.isArray(value)) {
    const items = parts.map((p) => p.items).filter(Boolean);
    if (items.length) value.forEach((v) => unknownFields({ anyOf: items }, v, `${path}[]`, out));
    return out;
  }
  if (!parts.some((p) => p.properties) || parts.some((p) => p.additionalProperties && typeof p.additionalProperties === 'object')) return out;
  for (const [k, v] of Object.entries(value)) {
    const props = parts.map((p) => p.properties?.[k]).filter(Boolean);
    if (!props.length) out.add(`${path}.${k}`);
    else unknownFields({ anyOf: props }, v, `${path}.${k}`, out);
  }
  return out;
}

// The most specific route first: /channels/{id}/messages/pins before /channels/{id}/messages/{message_id}.
const routes = Object.entries(doc.paths)
  .map(([p, ops]) => ({ p, ops, re: new RegExp(`^${p.replace(/\{[^}]+\}/g, '([^/]+)')}$`), wild: (p.match(/\{/g) ?? []).length }))
  .sort((a, b) => a.wild - b.wild);
const used = new Map();
const problems = new Map();
const note = (kind, where, text, example) => {
  const key = `${kind} | ${where} | ${text}`;
  const p = problems.get(key) ?? { n: 0, example };
  p.n++;
  problems.set(key, p);
};
const errorsOf = (v) =>
  (v.errors ?? [])
    .filter((e) => !['anyOf', 'oneOf', 'if'].includes(e.keyword))
    .slice(0, 4)
    .map((e) => `${e.instancePath || '/'} ${e.message}${e.params?.allowedValues ? ` ${JSON.stringify(e.params.allowedValues).slice(0, 80)}` : ''}`)
    .join('; ') || (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`).join('; ');

const adminDocument = Object.keys(doc.paths).some((p) => p.startsWith('/admin/'));
let count = 0;
let others = 0;
for (const line of readFileSync(logFile, 'utf8').split('\n')) {
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  count++;
  if (r.path.startsWith('/admin/') !== adminDocument) {
    others++;
    continue;
  }
  const method = r.method.toLowerCase();
  const route = routes.find((x) => x.ops[method] && x.re.test(r.path));
  if (!route) {
    note('NO SUCH ROUTE', `${r.method} ${r.path.replace(/\d{5,}/g, ':id')}`, String(r.status));
    continue;
  }
  const op = route.ops[method];
  const where = `${r.method} ${route.p}`;
  const u = used.get(where) ?? { ok: 0, refused: new Map() };
  used.set(where, u);
  const outcome = `${r.status} ${r.answer?.code}`;
  if (r.status < 400) u.ok++;
  else u.refused.set(outcome, (u.refused.get(outcome) ?? 0) + 1);

  // What the simulated server refused on purpose (closed DMs, missing permissions) is checked as well: the real one would get it.
  const params = [...(route.ops.parameters ?? []), ...(op.parameters ?? [])].map(deref);
  for (const [k, v] of Object.entries(r.query ?? {})) {
    const p = params.find((x) => x.in === 'query' && x.name === k);
    if (!p) {
      note('UNKNOWN QUERY', where, k, v);
      continue;
    }
    const check = compile({ type: 'object', properties: { v: p.schema ?? {} } }, loose);
    if (!check({ v })) note('QUERY', where, `${k}=${v}: ${errorsOf(check)}`);
  }
  const content = op.requestBody && deref(op.requestBody).content;
  const bodySchema = content && (content['application/json']?.schema ?? Object.values(content)[0]?.schema);
  const hasBody = r.body !== null && r.body !== undefined && !(typeof r.body === 'object' && !Array.isArray(r.body) && !Object.keys(r.body).length);
  if (hasBody) {
    if (!bodySchema) note('BODY NOT EXPECTED', where, JSON.stringify(r.body).slice(0, 100));
    else {
      const check = compile(bodySchema);
      if (!check(r.body)) note(r.status < 400 ? 'BODY' : 'BODY (refused)', where, errorsOf(check), JSON.stringify(r.body).slice(0, 400));
      for (const field of unknownFields(bodySchema, r.body)) note('IGNORED BY FLUXER', where, field, JSON.stringify(r.body).slice(0, 200));
    }
  } else if (bodySchema && deref(op.requestBody).required) {
    const check = compile(bodySchema);
    if (!check(r.body ?? {})) note('BODY MISSING', where, errorsOf(check));
  }

  const response = op.responses?.[r.status] ?? null;
  if (!response) {
    if (r.status < 400) note('STATUS', where, `${r.status} not among ${Object.keys(op.responses ?? {})}`);
    continue;
  }
  const schema = Object.values(deref(response).content ?? {})[0]?.schema;
  if (r.status < 400 && schema && r.answer !== null) {
    const check = compile(schema);
    if (!check(r.answer)) note('ANSWER', where, errorsOf(check), JSON.stringify(r.answer).slice(0, 300));
    for (const field of unknownFields(schema, r.answer)) note('ANSWER HAS MORE', where, field);
  } else if (r.status < 400 && Boolean(schema) !== (r.answer !== null)) note('ANSWER', where, `${schema ? 'should have' : 'should not have'} a body`);
}

console.log(`${count} requests, ${used.size} routes${others ? `; ${others} to the ${adminDocument ? 'public' : 'admin'} API, which has a document of its own` : ''}`);
if (listRoutes) {
  for (const [route, u] of [...used].sort()) {
    const refused = u.refused.size ? ` (refused: ${[...u.refused].map(([what, n]) => `${what} ×${n}`).join(', ')})` : '';
    console.log(`  ${route}: ${u.ok}${refused}`);
  }
}
for (const [key, p] of [...problems].sort()) console.log(`${key}  ×${p.n}${p.example ? `\n      e.g. ${String(p.example).slice(0, 300)}` : ''}`);
