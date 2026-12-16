/**
 * @proofloop/runtime — the Review report artifact (`review-report.json`), the
 * B2 / B3 carrier of a Review PASS (S73-A-T01 / PO-S73-A-01..03, 06, 09).
 *
 * Owners (read, never restated here):
 *   - `.agents/contracts/brain/automation/stage-review.md#Envelope schema`: the two arrays
 *     (`enforcement_points` required on PASS; `non_blocking_observations`
 *     required and allowed empty) and the observation entry shape;
 *   - `.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract`:
 *     the artifact lives at
 *     `delivery/stages/<stage>/evidence/<cycle>/review-report.json`, is
 *     published in the SAME controlled Git commit as the Review Evidence unit,
 *     is transcribed VERBATIM by Brain, is NOT an Evidence `basis` entry and is
 *     NOT a MES fact (PASS writes no MES);
 *   - `tech-spec/acceptance.md#/entities/STATIC-29` supplement: every
 *     `obligation_ref` / carried `target_ref` must resolve, and every
 *     `enforcement_point` must name a real enforcement location.
 *
 * What this module does NOT do: it never writes Git/MES/files, never routes and
 * never accepts a Stage. It owns the artifact's closed shape (derived from the
 * SAME envelope declaration, so the two can never drift), its canonical bytes,
 * its verbatim correspondence with the Reviewer envelope, and reference
 * resolvability against an exact Git tree. The publish transaction
 * (`flow-evidence-publish.ts`) writes it in the unit's commit; Brain's
 * acceptance read (`assertReviewReportAcceptable`) refuses a missing,
 * unreadable or inconsistent artifact.
 */
import { execFileSync } from 'node:child_process';
import {
  EnvelopeValidationError,
  declaredField,
  validateDeclaredFieldValue,
  type EnvelopePayload,
} from '../envelope/mechanism';
import { REVIEW_SCHEMA } from '../envelope/review-envelope';

/** The artifact file name inside the controlled stage/cycle evidence dir. */
export const REVIEW_REPORT_FILE_NAME = 'review-report.json' as const;

/**
 * Closed artifact field set: EXACTLY the two carrier arrays of
 * stage-review.md's envelope. It is DECLARED, not restated — the values are
 * validated through the envelope's own field declarations
 * (`REVIEW_SCHEMA.declaration`), so the artifact can never carry a shape the
 * envelope does not own.
 */
export const REVIEW_REPORT_FIELDS = ['obligation_evidence', 'enforcement_points', 'non_blocking_observations'] as const;

/** One carrier array name of the artifact. */
export type ReviewReportField = (typeof REVIEW_REPORT_FIELDS)[number];

/** The artifact payload: the two carrier arrays, verbatim from the envelope. */
export type ReviewReport = Readonly<
  Record<ReviewReportField, readonly Readonly<Record<string, unknown>>[]>
>;

/** The stage/cycle subject the artifact is addressed by. */
export interface ReviewReportSubject {
  readonly stage_id: string;
  readonly delivery_cycle_id: string;
}

/** Typed refusal of the artifact layer (reuses the §7 RESULT_INVALID outcome). */
export class ReviewReportError extends EnvelopeValidationError {
  constructor(message: string, fieldErrors: readonly { readonly path: string; readonly message: string }[] = []) {
    super('RESULT_INVALID', message, fieldErrors);
    this.name = 'ReviewReportError';
    Object.setPrototypeOf(this, ReviewReportError.prototype);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The controlled artifact path of one stage/cycle (`delivery/stages/<s>/evidence/<c>/review-report.json`). */
export function reviewReportPath(subject: ReviewReportSubject): string {
  const stage = subject.stage_id;
  const cycle = subject.delivery_cycle_id;
  if (typeof stage !== 'string' || !/^S\d+$/.test(stage)) {
    throw new ReviewReportError(
      `review report subject stage_id ${JSON.stringify(stage)} is not a canonical Stage ID (^S\\d+$)`,
      [{ path: 'review_report.stage_id', message: 'Expected a canonical Stage ID' }],
    );
  }
  if (typeof cycle !== 'string' || cycle.length === 0 || /[\u0000-\u001f\u007f]/.test(cycle)) {
    throw new ReviewReportError(
      `review report subject delivery_cycle_id ${JSON.stringify(cycle)} is not a usable cycle token`,
      [{ path: 'review_report.delivery_cycle_id', message: 'Expected a non-empty cycle token' }],
    );
  }
  return `delivery/stages/${stage}/evidence/${cycle}/${REVIEW_REPORT_FILE_NAME}`;
}

/** The declared envelope field of one artifact array (single shape source). */
function carrierDeclaration(field: ReviewReportField) {
  const declaration = declaredField(REVIEW_SCHEMA, field);
  if (declaration === undefined) {
    throw new ReviewReportError(
      `the review envelope declares no ${JSON.stringify(field)} field — the report artifact cannot carry it`,
      [{ path: `review_report.${field}`, message: 'Expected a declared review envelope carrier' }],
    );
  }
  return declaration;
}

/**
 * Closed validation of one artifact payload — the SAME value rules (and the
 * same nested presence conditions) the envelope executes for these two fields.
 *
 * @throws {ReviewReportError} on any closed-shape violation.
 */
export function validateReviewReport(value: unknown): ReviewReport {
  if (!isPlainObject(value)) {
    throw new ReviewReportError('review report must be a closed object carrying the two carrier arrays');
  }
  const errors: { path: string; message: string }[] = [];
  for (const key of Object.keys(value)) {
    if (!(REVIEW_REPORT_FIELDS as readonly string[]).includes(key)) {
      errors.push({
        path: `review_report.${key}`,
        message: `Unknown field "${key}" (closed: ${REVIEW_REPORT_FIELDS.join(', ')})`,
      });
    }
  }
  for (const field of REVIEW_REPORT_FIELDS) {
    const present = Object.prototype.hasOwnProperty.call(value, field);
    if (!present) {
      // Both arrays are part of the artifact (it only exists on the PASS path,
      // where the envelope requires both): an absent array is never "empty".
      errors.push({ path: `review_report.${field}`, message: 'Required field is missing' });
      continue;
    }
    errors.push(...validateDeclaredFieldValue(carrierDeclaration(field), value[field], `review_report.${field}`));
  }
  if (errors.length > 0) {
    throw new ReviewReportError(
      `review report validation failed: ${errors.map((error) => `${error.path}: ${error.message}`).join('; ')}`,
      errors,
    );
  }
  const report = value as unknown as ReviewReport;
  // Duplicate obligations are the same defect on the artifact as in the
  // envelope (one obligation = one enforcement point).
  const seenObligationEvidence = new Set<string>();
  for (const [index, entry] of report.obligation_evidence.entries()) {
    const obligationRef = entry.obligation_ref;
    if (typeof obligationRef !== 'string') continue;
    if (seenObligationEvidence.has(obligationRef)) {
      throw new ReviewReportError(
        `review report repeats obligation_ref ${JSON.stringify(obligationRef)} — each Plan PO / Seam obligation is reported exactly once`,
        [
          {
            path: `review_report.obligation_evidence[${index}].obligation_ref`,
            message: 'Duplicate obligation_ref in the same PASS report',
          },
        ],
      );
    }
    seenObligationEvidence.add(obligationRef);
    const evidenceRefs = entry.evidence_refs;
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0 || entry.gap !== undefined) {
      throw new ReviewReportError(
        `review report obligation_evidence[${index}] ${JSON.stringify(obligationRef)} carries no accepted evidence${entry.gap === undefined ? '' : ` (gap ${JSON.stringify(entry.gap)})`} — 缺证不能 PASS`,
        [
          {
            path: `review_report.obligation_evidence[${index}].evidence_refs`,
            message: 'A Review PASS report requires non-empty accepted evidence_refs for every obligation (no gap)',
          },
        ],
      );
    }
  }
  const seenEnforcementPoints = new Set<string>();
  for (const [index, entry] of report.enforcement_points.entries()) {
    const obligationRef = entry.obligation_ref;
    if (typeof obligationRef !== 'string') continue;
    if (seenEnforcementPoints.has(obligationRef)) {
      throw new ReviewReportError(
        `review report repeats obligation_ref ${JSON.stringify(obligationRef)} — each newly added / changed acceptance obligation is reported exactly once`,
        [
          {
            path: `review_report.enforcement_points[${index}].obligation_ref`,
            message: 'Duplicate obligation_ref in the same PASS report',
          },
        ],
      );
    }
    seenEnforcementPoints.add(obligationRef);
  }
  return report;
}

/**
 * Same-source produce: validates through the same rules as `validateReviewReport`
 * and returns the input untouched (canonical bytes are produced by
 * `serializeReviewReport`, never by rewriting values here).
 */
export function constructReviewReport(value: unknown): ReviewReport {
  return validateReviewReport(value);
}

/** Canonical artifact bytes: the three carrier arrays in declaration order, 2-space JSON, one trailing newline. */
export function serializeReviewReport(report: ReviewReport): string {
  const validated = validateReviewReport(report);
  return `${JSON.stringify(
    {
      obligation_evidence: validated.obligation_evidence,
      enforcement_points: validated.enforcement_points,
      non_blocking_observations: validated.non_blocking_observations,
    },
    null,
    2,
  )}\n`;
}
/**
 * VERBATIM transcription of a validated Review envelope into the artifact
 * payload (runtime.md: "Brain 只做原样转写"). No field is derived, reordered,
 * defaulted or invented: the values are the envelope's own arrays, and both
 * must be present (the envelope schema already guarantees that for PASS).
 */
export function reviewReportFromEnvelope(envelope: EnvelopePayload | Record<string, unknown>): ReviewReport {
  if (!isPlainObject(envelope)) {
    throw new ReviewReportError('the review report source must be the reviewer envelope object');
  }
  const report: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const field of REVIEW_REPORT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(envelope, field)) {
      missing.push(field);
      continue;
    }
    report[field] = envelope[field];
  }
  if (missing.length > 0) {
    throw new ReviewReportError(
      `the reviewer envelope carries no ${missing.map((field) => JSON.stringify(field)).join(', ')} — the artifact is a transcription, never a reconstruction`,
      missing.map((field) => ({ path: `review_report.${field}`, message: 'The envelope does not carry this carrier' })),
    );
  }
  return validateReviewReport(report);
}

/** Parse artifact bytes into the closed payload (typed refusal on malformed JSON / shape). */
export function parseReviewReport(text: string, label = 'review report'): ReviewReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ReviewReportError(
      `${label} is not parseable JSON (${error instanceof Error ? error.message : String(error)}) — a tampered or truncated artifact is never accepted`,
    );
  }
  return validateReviewReport(parsed);
}

/** Canonical comparison of one carrier array (order significant, keys order-insensitive). */
function canonicalCarrierValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalCarrierValue(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalCarrierValue(record[key])}`).join(',')}}`;
  }
  if (value === undefined) return 'undefined';
  return JSON.stringify(value);
}

/**
 * The artifact must be the envelope's arrays ITEM BY ITEM (runtime.md
 * consistency contract): a deleted obligation, an added observation, a
 * reordered list or an edited field is a typed refusal — never a silent choice
 * between the two carriers.
 *
 * @throws {ReviewReportError} on any difference.
 */
export function assertReviewReportMatchesEnvelope(
  report: ReviewReport,
  envelope: EnvelopePayload | Record<string, unknown>,
): void {
  const validated = validateReviewReport(report);
  if (!isPlainObject(envelope)) {
    throw new ReviewReportError('the review report comparison target must be the reviewer envelope object');
  }
  for (const field of REVIEW_REPORT_FIELDS) {
    const expected = envelope[field];
    const actual = validated[field];
    if (canonicalCarrierValue(expected) !== canonicalCarrierValue(actual)) {
      throw new ReviewReportError(
        `review report ${field} does not equal the reviewer envelope's ${field} item by item — the artifact is a verbatim transcription, and a divergence is never accepted`,
        [{ path: `review_report.${field}`, message: `The artifact and the envelope disagree on ${field}` }],
      );
    }
  }
}

/** Read one root-relative text blob from an exact tree (undefined = absent). */
export interface ReviewReportReferenceReader {
  readonly readText: (rootRelativePath: string) => string | undefined;
}

function splitRef(value: string): { readonly path: string; readonly anchor: string } | null {
  const index = value.indexOf('#');
  if (index < 0) return null;
  const pathPart = value.slice(0, index);
  const anchorPart = value.slice(index + 1);
  if (pathPart.length === 0 || anchorPart.length === 0) return null;
  return { path: pathPart, anchor: anchorPart };
}

/**
 * The anchor segment of a `path#anchor` ref: `#/entities/STATIC-29` and
 * `#po-s73-a-01` are both addressed by their last segment, which is the id the
 * owner document actually carries.
 */
function anchorId(anchor: string): string {
  const trimmed = anchor.replace(/^\/+/, '');
  const segments = trimmed.split('/').filter((segment) => segment.length > 0);
  return segments.length === 0 ? trimmed : segments[segments.length - 1];
}

/**
 * The canonical entity marker of one Authority / Plan blob
 * (`<!-- proofloop:entity id="…" kind="…" -->`), the SAME syntax the
 * slice-proof projection resolves.
 */
const CANONICAL_ENTITY_MARKER_RE = /<!--\s*proofloop:entity\s+id="([^"]+)"\s+kind="([a-z_]+)"\s*-->/g;

/** The `#/entities/<id>` form of an observation target anchor. */
const ENTITY_ANCHOR_RE = /^\/entities\/([^/]+)$/;

/**
 * Every attribute of one HTML start-tag body, lower-cased (`a id="x" name='y'`).
 * Only the attribute NAMES `id` / `name` are ever judged; a look-alike attribute
 * (`href`, `data-id`, …) is a different attribute and defines nothing.
 */
function startTagAttributes(tagBody: string): Map<string, string[]> {
  const attributes = new Map<string, string[]>();
  for (const match of tagBody.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3];
    attributes.set(name, [...(attributes.get(name) ?? []), value]);
  }
  return attributes;
}

/** How many times `text` defines `id` through a real `<a id="…">` / `<a name="…">` element. */
function explicitAnchorDefinitionCount(text: string, id: string): number {
  let count = 0;
  for (const match of text.matchAll(/<a\b([^>]*)>/gi)) {
    const attributes = startTagAttributes(match[1]);
    // ONE element is ONE definition: `<a id="x" name="x">` still defines `x`
    // once, while two such elements are a real duplicate.
    const values = [...(attributes.get('id') ?? []), ...(attributes.get('name') ?? [])];
    if (values.includes(id)) count += 1;
  }
  return count;
}

/** How many times `text` carries the canonical entity marker of `id`. */
function canonicalEntityMarkerCount(text: string, id: string): number {
  let count = 0;
  for (const match of text.matchAll(CANONICAL_ENTITY_MARKER_RE)) {
    if (match[1] === id) count += 1;
  }
  return count;
}

/**
 * Reference errors of ONE carried observation `target_ref` (S112-A-T01 /
 * PO-S112-A-04; `tech-spec/contracts.md#2.1.1` Review PASS 非阻断观察).
 *
 * A target resolves ONLY through the explicit definition its own form names,
 * and exactly ONE of them:
 *   - `path#id`  → a real `<a id="id">` or `<a name="id">` element whose value
 *                  equals `id` COMPLETELY (prefix / suffix / substring hits,
 *                  prose, headings, table text, non-`<a>` elements and
 *                  non-target attributes never define it);
 *   - `path#/entities/id` → the canonical `proofloop:entity` marker of `id`.
 *
 * Returns one message per violation (empty = resolvable).
 */
function observationTargetReferenceErrors(
  ref: string,
  label: string,
  reader: ReviewReportReferenceReader,
): string[] {
  const split = splitRef(ref);
  if (split === null) {
    return [`${label} ${JSON.stringify(ref)} is not a <root-relative path>#<anchor> ref`];
  }
  const text = reader.readText(split.path);
  if (text === undefined) {
    return [`${label} ${JSON.stringify(ref)} names ${JSON.stringify(split.path)}, which does not exist in the read tree`];
  }
  if (split.anchor.startsWith('/')) {
    const entity = ENTITY_ANCHOR_RE.exec(split.anchor);
    if (entity === null) {
      return [
        `${label} ${JSON.stringify(ref)} is not a canonical anchor: only \`path#id\` and \`path#/entities/<id>\` are forms of an observation target`,
      ];
    }
    const id = entity[1];
    const count = canonicalEntityMarkerCount(text, id);
    if (count === 1) return [];
    if (count === 0) {
      return [
        `${label} ${JSON.stringify(ref)} names the canonical entity marker ${JSON.stringify(
          id,
        )}, which ${JSON.stringify(split.path)} carries no explicit definition for (the \`#/entities/<id>\` form matches the canonical \`<!-- proofloop:entity id="…" kind="…" -->\` marker only)`,
      ];
    }
    return [
      `${label} ${JSON.stringify(ref)} matches ${count} canonical entity markers of ${JSON.stringify(
        id,
      )} — an observation target resolves to exactly ONE explicit definition`,
    ];
  }
  const id = split.anchor;
  const count = explicitAnchorDefinitionCount(text, id);
  if (count === 1) return [];
  if (count === 0) {
    return [
      `${label} ${JSON.stringify(ref)} names the anchor ${JSON.stringify(id)}, which ${JSON.stringify(
        split.path,
      )} carries no explicit definition for (a target needs a real \`<a id="${id}">\` or \`<a name="${id}">\` element with the complete value — prose, headings, table text and substrings never define it)`,
    ];
  }
  return [
    `${label} ${JSON.stringify(ref)} matches ${count} explicit definitions of ${JSON.stringify(
      id,
    )} — an observation target resolves to exactly ONE explicit definition`,
  ];
}

/**
 * Reference-resolvability errors of one artifact (STATIC-29 supplement): every
 * `obligation_ref` and every carried `target_ref` must resolve in the read tree
 * (file present AND its anchor present), and every `enforcement_point` must
 * name a file that exists AND a symbol that file actually contains. A
 * `not_carried` observation owns no target (it owns its reason instead).
 * A carried `target_ref` is judged by its OWN form's explicit definition
 * (`observationTargetReferenceErrors`, PO-S112-A-04) — it never resolves through
 * a loose substring hit.
 *
 * Returns one message per unresolvable reference (empty = fully resolvable).
 */
export function reviewReportReferenceErrors(
  report: ReviewReport,
  reader: ReviewReportReferenceReader,
): string[] {
  const validated = validateReviewReport(report);
  const errors: string[] = [];
  const resolveAnchor = (ref: string, label: string): void => {
    const split = splitRef(ref);
    if (split === null) {
      errors.push(`${label} ${JSON.stringify(ref)} is not a <root-relative path>#<anchor> ref`);
      return;
    }
    const text = reader.readText(split.path);
    if (text === undefined) {
      errors.push(`${label} ${JSON.stringify(ref)} names ${JSON.stringify(split.path)}, which does not exist in the read tree`);
      return;
    }
    const id = anchorId(split.anchor);
    if (!text.includes(`id="${id}"`) && !text.includes(split.anchor)) {
      errors.push(`${label} ${JSON.stringify(ref)} names the anchor ${JSON.stringify(id)}, which ${JSON.stringify(split.path)} does not carry`);
    }
  };

  for (const [index, entry] of validated.obligation_evidence.entries()) {
    const obligationRef = entry.obligation_ref;
    if (typeof obligationRef === 'string') {
      resolveAnchor(obligationRef, `obligation_evidence[${index}].obligation_ref`);
    }
  }

  for (const [index, entry] of validated.enforcement_points.entries()) {
    const obligationRef = entry.obligation_ref;
    if (typeof obligationRef === 'string') {
      resolveAnchor(obligationRef, `enforcement_points[${index}].obligation_ref`);
    }
    const enforcementPoint = entry.enforcement_point;
    if (typeof enforcementPoint !== 'string') continue;
    const split = splitRef(enforcementPoint);
    if (split === null) {
      errors.push(`enforcement_points[${index}].enforcement_point ${JSON.stringify(enforcementPoint)} is not a <root-relative path>#<symbol> ref`);
      continue;
    }
    const text = reader.readText(split.path);
    if (text === undefined) {
      errors.push(
        `enforcement_points[${index}].enforcement_point ${JSON.stringify(enforcementPoint)} names ${JSON.stringify(split.path)}, which does not exist in the read tree`,
      );
      continue;
    }
    if (!text.includes(split.anchor)) {
      errors.push(
        `enforcement_points[${index}].enforcement_point ${JSON.stringify(enforcementPoint)} names the symbol ${JSON.stringify(split.anchor)}, which ${JSON.stringify(split.path)} does not contain`,
      );
    }
  }

  for (const [index, observation] of validated.non_blocking_observations.entries()) {
    const targetRef = observation.target_ref;
    if (typeof targetRef !== 'string') continue; // not_carried owns a reason, not a target
    errors.push(...observationTargetReferenceErrors(targetRef, `non_blocking_observations[${index}].target_ref`, reader));
  }
  return errors;
}

/**
 * Fail-closed reference closure of one artifact.
 *
 * @throws {ReviewReportError} naming every unresolvable reference.
 */
export function assertReviewReportReferencesResolvable(
  report: ReviewReport,
  reader: ReviewReportReferenceReader,
): void {
  const errors = reviewReportReferenceErrors(report, reader);
  if (errors.length > 0) {
    throw new ReviewReportError(
      `review report reference closure failed: ${errors.join('; ')} — an obligation without a real enforcement point is a blocking defect (STATIC-29 supplement)`,
      errors.map((message) => ({ path: 'review_report', message })),
    );
  }
}

/**
 * Is this root-relative path the Review report ARTIFACT (as opposed to an
 * Evidence unit)? The retained layout holds `<family>/<hex>.json` units and, in
 * the same stage/cycle evidence dir, this ONE named artifact. A unit identity
 * can never be `review-report.json` (the unit path grammar requires the family
 * directory + hex identity), so the basename decides it exactly. Enumerations
 * that treat every `.json` in an evidence dir as a unit MUST skip this name —
 * it is a controlled artifact, never an unreadable/foreign unit.
 */
export function isReviewReportArtifactPath(rootRelativePath: string): boolean {
  const segments = rootRelativePath.split('/');
  return segments[segments.length - 1] === REVIEW_REPORT_FILE_NAME;
}

/** A reader over one exact Git tree (`<commit>:<path>`), read-only plumbing. */
export function gitReviewReportReferenceReader(gitRoot: string, commit: string): ReviewReportReferenceReader {
  const cache = new Map<string, string | undefined>();
  return {
    readText(rootRelativePath: string): string | undefined {
      if (cache.has(rootRelativePath)) return cache.get(rootRelativePath);
      let value: string | undefined;
      try {
        value = execFileSync('git', ['cat-file', '-p', `${commit}:${rootRelativePath}`], {
          cwd: gitRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        value = undefined; // absent object: an unresolvable reference, never a crash
      }
      cache.set(rootRelativePath, value);
      return value;
    },
  };
}

/**
 * Read the artifact of one stage/cycle from an EXACT Git commit.
 *
 * @throws {ReviewReportError} when the artifact is absent, unparseable or
 *   carries an out-of-closure shape (no fallback to a later commit / the
 *   worktree: "same batch" is an exact-commit property).
 */
export function readReviewReport(root: string, commit: string, subject: ReviewReportSubject): ReviewReport {
  const path = reviewReportPath(subject);
  let text: string;
  try {
    text = execFileSync('git', ['cat-file', '-p', `${commit}:${path}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new ReviewReportError(
      `no review report at ${JSON.stringify(path)} in commit ${JSON.stringify(commit)} — a Review PASS without its report artifact in the same commit is not accepted`,
      [{ path, message: 'Missing review report artifact' }],
    );
  }
  return parseReviewReport(text, path);
}

/**
 * Brain's acceptance read of a Review PASS (runtime.md review-result-contract):
 * the report must exist in the SAME commit as the Review Evidence unit, carry
 * the closed shape, resolve every reference against that commit's tree, and —
 * when the Reviewer envelope is supplied — equal that envelope item by item.
 *
 * @throws {ReviewReportError} on any of the above.
 */
export function assertReviewReportAcceptable(
  root: string,
  commit: string,
  subject: ReviewReportSubject,
  envelope?: EnvelopePayload | Record<string, unknown>,
): ReviewReport {
  const report = readReviewReport(root, commit, subject);
  if (envelope !== undefined) {
    assertReviewReportMatchesEnvelope(report, envelope);
  }
  assertReviewReportReferencesResolvable(report, gitReviewReportReferenceReader(root, commit));
  return report;
}
