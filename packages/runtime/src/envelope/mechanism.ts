/**
 * @proofloop/runtime — envelope single-source mechanism (S15-A-T01 / PO-S15-A-01).
 *
 * Every message schema is ONE declaration executed by ONE implementation that
 * provides BOTH `construct` (send side: produce the send content) and
 * `validate` (receive side: check received content) — a single schema
 * source; no second hand-maintained field list exists anywhere (S15 Stage
 * default discipline: single schema source / closed sets / fail closed;
 * architecture FR-011; contracts §7 typed errors; acceptance STATIC-11 /
 * STATIC-37 owner layering).
 *
 * The mechanism is a SHARED PRIMITIVE ONLY:
 *   - it declares field name / exact case / presence (required, optional,
 *     conditional) / closed values (enum, string, opaque, list, nested
 *     object) through one closed declaration surface
 *     (`EnvelopeFieldDeclaration` / `EnvelopeValueRule`);
 *   - it EXECUTES the declaration with the SAME code path for construct and
 *     validate (`executeDeclaration` below is the single executor);
 *   - field SEMANTICS stay in the owning family modules (worker-cv-family,
 *     work-packet-family, ...): a family owns `check` predicates and
 *     conditional-presence functions; the mechanism never interprets
 *     business rules, never knows a concrete message type, never routes,
 *     never dispatches and never writes anything.
 *
 * Contract:
 *   - `construct` fails closed on unknown fields / missing required fields /
 *     non-closed values and otherwise returns the input UNTOUCHED (no copy,
 *     no rewrite, no normalization, no derived identity): the returned
 *     object IS the send content and always passes `validate` of the same
 *     schema (binding values preserved byte for byte — actionToken, plan
 *     refs, git basis, ids and similar binding fields are never derived,
 *     rewritten or re-keyed);
 *   - `validate` applies the same executor to received content and returns
 *     the input on success — it never rewrites binding values;
 *   - typed fail-closed errors reuse the EXISTING closed §7 codes
 *     RESULT_INVALID (unknown / missing / non-closed content) and
 *     RESULT_BINDING_MISMATCH (binding-level mismatch — constructible by
 *     family modules through the same typed error), per the framework
 *     `fail-closed-mechanical-rules` oracle
 *     (.agents/contracts/brain/automation/runtime.md), with the same structured `{path, message}` field errors
 *     as the existing Result / Work Packet seams — no new error system is
 *     introduced (contracts §7).
 *
 * This module is IMPORT-FREE: it contains no filesystem / Git / MES /
 * transport machinery, so it structurally cannot write MES, Git or files,
 * cannot route and cannot dispatch. It does not read or modify any MES
 * fact, does not create a message registry / bus and does not touch the
 * CLI (S15 Stage default discipline: entry no-write / no-route; E2E-33).
 */

/** A produced / received envelope: exactly the fields of one declared schema. */
export type EnvelopePayload = Record<string, unknown>;

/**
 * Closed §7 typed outcomes reused by the mechanism (existing error codes —
 * framework fail-closed-mechanical-rules; no new error system).
 */
export type EnvelopeValidationCode = 'RESULT_INVALID' | 'RESULT_BINDING_MISMATCH';

/** Per-field structured validation error (house shape: {path, message}). */
export interface EnvelopeFieldError {
  readonly path: string;
  readonly message: string;
}

/**
 * Typed fail-closed error. `code` is the canonical property; `outcome` is an
 * alias for callers that use the Result-validation error convention (same
 * convention as WorkPacketValidationError).
 */
export class EnvelopeValidationError extends Error {
  public readonly code: EnvelopeValidationCode;
  public readonly outcome: EnvelopeValidationCode;
  public readonly fieldErrors: readonly EnvelopeFieldError[];

  constructor(
    code: EnvelopeValidationCode,
    message: string,
    fieldErrors: readonly EnvelopeFieldError[] = [],
  ) {
    super(message);
    this.name = 'EnvelopeValidationError';
    this.code = code;
    this.outcome = code;
    this.fieldErrors = fieldErrors;
    Object.setPrototypeOf(this, EnvelopeValidationError.prototype);
  }
}

/**
 * Closed presence verdicts the mechanism enforces. Presence is part of the
 * single declaration surface: fields are required, optional or conditionally
 * required/forbidden in the exact shape declared by each family.
 */
export type EnvelopePresenceVerdict = 'required' | 'optional' | 'forbidden';

/**
 * Conditional presence DECLARED BY A FAMILY: given the received payload, the
 * field is required / optional / forbidden. The mechanism executes the
 * declaration; the family owns the business condition (e.g. a field required
 * exactly under one execution mode and forbidden otherwise).
 */
export type EnvelopePresenceCondition = (received: EnvelopePayload) => EnvelopePresenceVerdict;

/** Presence rule: literal for stateless fields, family function for conditional fields. */
export type EnvelopeFieldPresence = 'required' | 'optional' | EnvelopePresenceCondition;

/**
 * Closed value rules (shared primitives). `string` = non-empty text without
 * control characters; `opaque` = same lexical rule, reserved by convention
 * for binding / lane values (actionToken, resultId, refs) that must never be
 * normalized or re-keyed; `enum` = closed string set; `list` = array of one
 * element rule with an optional non-empty requirement; `object` = nested
 * closed object with its own field declarations; `check` = family-declared
 * predicate returning an error message or null (mechanism executes, family
 * owns the semantics).
 */
export type EnvelopeValueRule =
  | { readonly kind: 'string' }
  | { readonly kind: 'opaque' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'list'; readonly element: EnvelopeValueRule; readonly nonEmpty?: boolean }
  | { readonly kind: 'object'; readonly fields: readonly EnvelopeFieldDeclaration[] }
  | { readonly kind: 'check'; readonly check: (value: unknown) => string | null };

/**
 * One closed field declaration: exact case-sensitive name, presence rule and
 * value rule — the single declaration surface for field name / case /
 * required / conditional / enum (S15-A-T01 semantic scope).
 */
export interface EnvelopeFieldDeclaration<Name extends string = string> {
  /** Exact case-sensitive envelope key (closed field name). */
  readonly name: Name;
  /** Presence rule: literal for stateless fields, family function for conditional fields. */
  readonly presence: EnvelopeFieldPresence;
  /** Value rule: one closed shared primitive or a family predicate. */
  readonly kind: EnvelopeValueRule;
}

/** One message schema declaration: a name and its closed field set. */
export interface EnvelopeSchemaDeclaration {
  readonly name: string;
  readonly fields: readonly EnvelopeFieldDeclaration[];
}

/**
 * The same-source construct/validate pair produced from ONE declaration.
 * `construct` produces the send content (must always pass `validate`);
 * `validate` checks received content. Both are the same executor.
 */
export interface EnvelopeSchema {
  readonly construct: (input: unknown) => EnvelopePayload;
  readonly validate: (value: unknown) => EnvelopePayload;
  /**
   * The exact declaration object this schema executes (S15-J-T01). Exposed so
   * a family module derives its exported closed-set descriptions from the SAME
   * object the executor consumes — never a second hand-maintained field list.
   */
  readonly declaration: EnvelopeSchemaDeclaration;
}

// ---------------------------------------------------------------------------
// Internal helpers (pure; no imports)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is EnvelopePayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** C0 control / DEL / line/paragraph separator guard (same rule as the existing seams). */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

function declarationFail(message: string, fieldErrors: readonly EnvelopeFieldError[]): never {
  throw new EnvelopeValidationError('RESULT_INVALID', message, fieldErrors);
}

const VALUE_KINDS = new Set(['string', 'opaque', 'enum', 'list', 'object', 'check']);
const PRESENCE_LITERALS = new Set(['required', 'optional']);

function assertNonEmptyName(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || hasControlCharacter(value)) {
    declarationFail(`${path} must be a non-empty field name without control characters`, [
      { path, message: 'Expected a non-empty name without control characters' },
    ]);
  }
  return value;
}

function assertValueRule(rule: EnvelopeValueRule, path: string): void {
  if (!isPlainObject(rule)) {
    declarationFail(`${path} must be a value rule object`, [{ path, message: 'Expected a value rule object' }]);
  }
  const ruleKind = rule.kind as unknown;
  if (typeof ruleKind !== 'string' || !VALUE_KINDS.has(ruleKind)) {
    declarationFail(`${path}.kind must be one of: ${[...VALUE_KINDS].join(', ')}`, [
      { path: `${path}.kind`, message: `Expected one of: ${[...VALUE_KINDS].join(', ')}` },
    ]);
  }
  switch (rule.kind) {
    case 'enum': {
      if (!Array.isArray(rule.values) || rule.values.length === 0) {
        declarationFail(`${path}.values must be a non-empty array of non-empty strings`, [
          { path: `${path}.values`, message: 'Expected a non-empty array of non-empty strings' },
        ]);
      }
      const seen = new Set<string>();
      rule.values.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.length === 0) {
          declarationFail(`${path}.values[${index}] must be a non-empty string`, [
            { path: `${path}.values[${index}]`, message: 'Expected a non-empty string' },
          ]);
        }
        if (seen.has(entry)) {
          declarationFail(`${path}.values contains duplicate ${JSON.stringify(entry)}`, [
            { path: path, message: 'Closed enum values must be unique' },
          ]);
        }
        seen.add(entry);
      });
      break;
    }
    case 'list': {
      if (!isPlainObject(rule.element)) {
        declarationFail(`${path}.element must be a value rule object`, [
          { path: `${path}.element`, message: 'Expected a value rule object' },
        ]);
      }
      assertValueRule(rule.element, `${path}.element`);
      if (rule.nonEmpty !== undefined && typeof rule.nonEmpty !== 'boolean') {
        declarationFail(`${path}.nonEmpty must be a boolean`, [
          { path: `${path}.nonEmpty`, message: 'Expected a boolean' },
        ]);
      }
      break;
    }
    case 'object': {
      if (!Array.isArray(rule.fields) || rule.fields.length === 0) {
        declarationFail(`${path}.fields must be a non-empty array of field declarations`, [
          { path: `${path}.fields`, message: 'Expected a non-empty array of field declarations' },
        ]);
      }
      rule.fields.forEach((field, index) => assertFieldDeclaration(field, `${path}.fields[${index}]`));
      break;
    }
    case 'check': {
      if (typeof rule.check !== 'function') {
        declarationFail(`${path}.check must be a family predicate returning an error message or null`, [
          { path: `${path}.check`, message: 'Expected a predicate function' },
        ]);
      }
      break;
    }
    case 'string':
    case 'opaque':
      break;
    default: {
      // Exhaustive guard: the closed kind set above is the only legal input.
      const exhaustive: never = rule;
      declarationFail(`${path}.kind is not a closed value kind`, [
        { path: `${path}.kind`, message: `Unexpected kind ${JSON.stringify(exhaustive)}` },
      ]);
    }
  }
}

function assertFieldDeclaration(field: EnvelopeFieldDeclaration, path: string): void {
  if (!isPlainObject(field)) {
    declarationFail(`${path} must be a field declaration object`, [
      { path, message: 'Expected a field declaration object' },
    ]);
  }
  assertNonEmptyName(field.name, `${path}.name`);
  const presence = field.presence;
  if (
    typeof presence !== 'string' ||
    (!PRESENCE_LITERALS.has(presence) && typeof presence !== 'function')
  ) {
    if (typeof presence !== 'function') {
      declarationFail(`${path}.presence must be "required", "optional" or a family presence function`, [
        { path: `${path}.presence`, message: 'Expected "required", "optional" or a presence function' },
      ]);
    }
  }
  if (typeof field.kind === 'undefined') {
    declarationFail(`${path}.kind is required`, [{ path: `${path}.kind`, message: 'Expected a value rule' }]);
  }
  assertValueRule(field.kind, `${path}.kind`);
}

// ---------------------------------------------------------------------------
// Value verification (executed by BOTH construct and validate)
// ---------------------------------------------------------------------------

function verifyValue(rule: EnvelopeValueRule, value: unknown, path: string, errors: EnvelopeFieldError[]): void {
  switch (rule.kind) {
    case 'string':
    case 'opaque': {
      if (typeof value !== 'string' || value.length === 0) {
        errors.push({ path, message: 'Expected a non-empty string' });
        return;
      }
      if (hasControlCharacter(value)) {
        errors.push({ path, message: 'Must not contain control characters' });
      }
      return;
    }
    case 'enum': {
      if (typeof value !== 'string' || !rule.values.includes(value)) {
        errors.push({
          path,
          message: `Expected one of: ${rule.values.map((v) => JSON.stringify(v)).join(', ')}`,
        });
      }
      return;
    }
    case 'list': {
      if (!Array.isArray(value)) {
        errors.push({ path, message: 'Expected an array' });
        return;
      }
      if (rule.nonEmpty === true && value.length === 0) {
        errors.push({ path, message: 'Expected a non-empty array' });
        return;
      }
      value.forEach((entry, index) => verifyValue(rule.element, entry, `${path}[${index}]`, errors));
      return;
    }
    case 'object': {
      if (!isPlainObject(value)) {
        errors.push({ path, message: 'Expected a closed object' });
        return;
      }
      checkFields(rule.fields, value, path, errors);
      return;
    }
    case 'check': {
      const failure = rule.check(value);
      if (failure !== null && typeof failure === 'string') {
        errors.push({ path, message: failure });
      }
      return;
    }
    default: {
      // Exhaustive guard: declarations are shape-checked at define time, so a
      // rule reaching here is a mechanism bug — fail closed rather than guess.
      const exhaustive: never = rule;
      declarationFail(`Unsupported value rule ${JSON.stringify(exhaustive)}`, [
        { path, message: 'Unsupported value rule' },
      ]);
    }
  }
}

function presenceVerdict(field: EnvelopeFieldDeclaration, received: EnvelopePayload): EnvelopePresenceVerdict {
  if (field.presence === 'required' || field.presence === 'optional') return field.presence;
  return field.presence(received);
}

function checkFields(
  fields: readonly EnvelopeFieldDeclaration[],
  record: EnvelopePayload,
  basePath: string,
  errors: EnvelopeFieldError[],
): void {
  // 1) Unknown keys (incl. any transport/session metadata, next-action /
  //    route / reasoning fields) fail closed — closed field set. Collect-all is
  //    the pre-existing behaviour (one error per unknown key); each refusal now
  //    also attaches THIS layer's complete legal closed set (S57-C-T04 /
  //    contracts §1.1「现状与实现义务」① envelope half): the names come from the
  //    SAME `fields` declaration the membership check reads, so a nested object
  //    layer prints its own nested set and the typed `RESULT_INVALID` /
  //    `EnvelopeValidationError` structure is untouched.
  const known = new Set<string>();
  fields.forEach((field) => known.add(field.name));
  const closedSchema = [...known].join(', ');
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      errors.push({
        path: `${basePath}.${key}`,
        message: `Unknown field "${key}" (closed schema: ${closedSchema})`,
      });
    }
  }
  // 2) Presence (required / optional / conditional) + closed value checks.
  for (const field of fields) {
    const path = `${basePath}.${field.name}`;
    const present = Object.prototype.hasOwnProperty.call(record, field.name);
    const verdict = presenceVerdict(field, record);
    if (verdict === 'required' && !present) {
      errors.push({ path, message: 'Required field is missing' });
      continue;
    }
    if (verdict === 'forbidden' && present) {
      errors.push({ path, message: 'Field is forbidden in this shape' });
      continue;
    }
    if (present) {
      verifyValue(field.kind, record[field.name], path, errors);
    }
  }
}

// ---------------------------------------------------------------------------
// Single executor (shared by construct and validate)
// ---------------------------------------------------------------------------

function executeDeclaration(declaration: EnvelopeSchemaDeclaration, input: unknown): EnvelopePayload {
  if (!isPlainObject(input)) {
    throw new EnvelopeValidationError('RESULT_INVALID', `${declaration.name} envelope must be an object`, [
      { path: declaration.name, message: 'Expected a closed object' },
    ]);
  }
  const errors: EnvelopeFieldError[] = [];
  checkFields(declaration.fields, input, declaration.name, errors);
  if (errors.length > 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `${declaration.name} envelope validation failed: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
      errors,
    );
  }
  // Success: return the input untouched — no copy, no rewrite, no
  // normalization, no derived identity (binding preservation).
  return input;
}

/**
 * Define one message schema: a single declaration executed by one
 * implementation with both `construct` and `validate`.
 *
 * Declaration-shape violations (duplicate field names, malformed presence /
 * value rules) fail closed at definition time with the same typed error, so
 * the single declaration surface stays trustworthy for every family module.
 *
 * @throws {EnvelopeValidationError} on a malformed declaration.
 */
export function defineEnvelopeSchema(declaration: EnvelopeSchemaDeclaration): EnvelopeSchema {
  if (!isPlainObject(declaration)) {
    declarationFail('A schema declaration must be an object', [
      { path: 'schema', message: 'Expected a schema declaration object' },
    ]);
  }
  assertNonEmptyName(declaration.name, 'schema.name');
  if (!Array.isArray(declaration.fields) || declaration.fields.length === 0) {
    declarationFail('schema.fields must be a non-empty array of field declarations', [
      { path: 'schema.fields', message: 'Expected a non-empty array of field declarations' },
    ]);
  }
  const seenNames = new Set<string>();
  declaration.fields.forEach((field, index) => {
    assertFieldDeclaration(field, `schema.fields[${index}]`);
    if (seenNames.has(field.name)) {
      declarationFail(`schema.fields declares duplicate field name ${JSON.stringify(field.name)}`, [
        { path: `schema.fields[${index}].name`, message: `Duplicate field name "${field.name}"` },
      ]);
    }
    seenNames.add(field.name);
  });

  return {
    construct: (input: unknown): EnvelopePayload => executeDeclaration(declaration, input),
    validate: (value: unknown): EnvelopePayload => executeDeclaration(declaration, value),
    declaration,
  };
}

/**
 * Single declaration → closed-set-description derivation entry point
 * (S15-J-T01 / PO-S15-J-01): read the declared field names back out of the
 * SAME declaration object a schema executes, in declaration order.
 *
 * Accepts the schema itself (`schema.declaration`), a bare
 * `EnvelopeSchemaDeclaration`, or one field-declaration array (for a nested
 * closed object). With `container`, it returns the field names of that
 * declared object field (e.g. `git_basis` / `maintenance_binding`).
 *
 * Pure and import-free: it only reads a declaration already in memory and
 * never writes, routes or dispatches.
 *
 * @throws {EnvelopeValidationError} when the source (or the named container)
 *   is not a declared closed object.
 */
export function declaredFieldNames(
  source: EnvelopeSchema | EnvelopeSchemaDeclaration | readonly EnvelopeFieldDeclaration[],
  container?: string,
): readonly string[] {
  const fields = resolveDeclarationFields(source);
  if (container === undefined) {
    return fields.map((field) => field.name);
  }
  const containerField = fields.find((field) => field.name === container);
  if (containerField === undefined) {
    declarationFail(`declaration has no field ${JSON.stringify(container)}`, [
      { path: container, message: `Expected a declared field "${container}"` },
    ]);
  }
  const rule = containerField.kind;
  if (rule.kind !== 'object') {
    declarationFail(`declared field ${JSON.stringify(container)} is not a closed object`, [
      { path: container, message: `Expected a declared closed object field "${container}"` },
    ]);
  }
  return rule.fields.map((field) => field.name);
}

/** Resolve the field-declaration array of a schema / declaration / field list. */
function resolveDeclarationFields(
  source: EnvelopeSchema | EnvelopeSchemaDeclaration | readonly EnvelopeFieldDeclaration[],
): readonly EnvelopeFieldDeclaration[] {
  if (Array.isArray(source)) {
    return source as readonly EnvelopeFieldDeclaration[];
  }
  const declaration = source as EnvelopeSchema | EnvelopeSchemaDeclaration;
  if ('declaration' in declaration) {
    return declaration.declaration.fields;
  }
  return declaration.fields;
}
/**
 * Execute ONE declared field's VALUE rule over a standalone carrier record.
 *
 * A family that derives a closed ARTIFACT from a subset of its own envelope
 * fields (the Review report carries `enforcement_points` /
 * `non_blocking_observations` verbatim, runtime.md review-result-contract)
 * must not restate that subset's shape in a second place. This entry runs the
 * SAME executor (`verifyValue`) over the SAME declaration the envelope uses,
 * so the artifact and the envelope can never drift apart. Presence is NOT
 * decided here (a derived artifact has its own presence contract); the caller
 * declares presence and passes the value.
 *
 * Pure and import-free: it reads a declaration already in memory and returns
 * the collected field errors (empty = the value satisfies the declaration).
 */
export function validateDeclaredFieldValue(
  field: EnvelopeFieldDeclaration,
  value: unknown,
  path: string,
): readonly EnvelopeFieldError[] {
  const errors: EnvelopeFieldError[] = [];
  verifyValue(field.kind, value, path, errors);
  return errors;
}

/**
 * The declared field object of one schema field (exact case-sensitive name).
 * Returns `undefined` when the schema declares no such field — a family
 * deriving an artifact from a subset cannot invent a field the envelope does
 * not own.
 */
export function declaredField(
  source: EnvelopeSchema | EnvelopeSchemaDeclaration | readonly EnvelopeFieldDeclaration[],
  name: string,
): EnvelopeFieldDeclaration | undefined {
  return resolveDeclarationFields(source).find((field) => field.name === name);
}
