/**
 * @proofloop/runtime — MES high-level semantic-event seam.
 *
 * Ownership (.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / architecture
 * #/entities/mes-operational-transaction-boundary; ADR-026 / E2E-33 /
 * STATIC-41): Brain/Host expresses only WHAT semantic outcome it accepted or
 * authorized, plus the evidence/basis that cannot be derived from current
 * durable state. Durable output schema, fact/ref identities, current-relation
 * resolution, predecessor/generation/Work-lineage/plan-binding derivation,
 * preservation and transaction plumbing belong to the Runtime MES
 * materializer (`mes/materialize.ts`), which composes the existing
 * transaction layer.
 *
 * This module owns exactly two things:
 *
 *   1. the closed machine schema of the Brain-facing semantic event
 *      (`MesSemanticEvent`); and
 *   2. the ONE mechanical semantic-event catalog — the unique machine owner of
 *      `event_kind -> { caller-owned fields, Runtime-derived fields, durable
 *      outputs, reused oracle, rejected caller fields, typed failure codes,
 *      replay identity, canonicalization }`.
 *
 * The catalog is tracked Runtime code plus table-driven tests. It is NOT a
 * second Authority document, NOT a router, and it never chooses route, repair,
 * Replan, next Task, next Stage or next action. Normative semantics stay in
 * `tech-spec/**` and the active Brain/MES Contracts.
 */
import type { MesFactEnvelope, MesFactKind, MesGitBasis } from './types';
import type { MesEvidenceBinding } from '../evidence/evidence-binding';
import {
  MES_EVIDENCE_BINDING_KEYS,
  MES_EVIDENCE_REF_KEYS,
  MES_EVIDENCE_SUBJECT_KEYS,
} from '../evidence/evidence-binding';
import type {
  EnvelopeFieldDeclaration,
  EnvelopePresenceCondition,
  EnvelopeValueRule,
} from '../envelope/mechanism';
import { AUTHORIZED_EXECUTION_BASIS_FIELDS, MES_GIT_BASIS_FIELDS } from './types';
import {
  LANE_START_ENTRY,
  LANE_START_EVENT_KIND,
  laneStartHandler,
} from './semantic-event-lane';
import {
  TASK_RESULT_ACCEPT_ENTRY,
  TASK_RESULT_ACCEPT_EVENT_KIND,
  taskResultAcceptHandler,
} from './semantic-event-task-result';
import {
  TASK_START_ENTRY,
  TASK_START_EVENT_KIND,
  taskStartHandler,
} from './semantic-event-task-start';
import {
  CV_RESULT_ENTRY,
  CV_RESULT_EVENT_KIND,
  cvResultHandler,
} from './semantic-event-cv';
import {
  FINDING_DISPOSITION_ENTRY,
  FINDING_DISPOSITION_EVENT_KIND,
  findingDispositionHandler,
} from './semantic-event-finding';
import {
  GIT_CANDIDATE_ENTRY,
  GIT_CANDIDATE_EVENT_KIND,
  gitCandidateHandler,
  GIT_INTEGRATION_ENTRY,
  GIT_INTEGRATION_EVENT_KIND,
  gitIntegrationHandler,
  GIT_CLEANUP_ENTRY,
  GIT_CLEANUP_EVENT_KIND,
  gitCleanupHandler,
} from './semantic-event-git';
import {
  STAGE_REVIEW_ENTRY,
  STAGE_REVIEW_EVENT_KIND,
  stageReviewHandler,
} from './semantic-event-review';
import {
  PROJECT_READY_ENTRY,
  PROJECT_READY_EVENT_KIND,
  projectReadyHandler,
} from './semantic-event-terminal';
import {
  PLANNING_ACCEPTANCE_ENTRY,
  PLANNING_ACCEPTANCE_EVENT_KIND,
  planningAcceptanceHandler,
} from './semantic-event-planning';
import {
  HUMAN_REQUIRED_RESOLUTION_ENTRY,
  HUMAN_REQUIRED_RESOLUTION_EVENT_KIND,
  humanRequiredResolutionHandler,
} from './semantic-event-human-required';
import {
  INTEGRATION_FAILURE_ENTRY,
  INTEGRATION_FAILURE_EVENT_KIND,
  integrationFailureHandler,
} from './semantic-event-integration';

/**
 * Caller payload fields that are NEVER legal in a Brain-facing semantic event,
 * regardless of event family: the low-level durable fact delta itself and the
 * retention/snapshot plumbing it implies (ADR-026 / STATIC-41). A family may
 * declare ADDITIONAL forbidden caller fields; it may never permit these.
 */
export const MES_FORBIDDEN_CALLER_FIELDS: readonly string[] = [
  'facts',
  'fact_id',
  'fact_ids',
  'mes_fact_envelopes',
  'retained_facts',
  'retained',
  'preserved_fact_ids',
  'resulting_fact_ids',
  'snapshot_sha256',
  'snapshot_fact_count',
];

/** Closed top-level keys of a Brain-facing semantic event. */
export const MES_SEMANTIC_EVENT_KEYS: readonly string[] = ['event_kind', 'payload', 'binding'];

/** Closed keys of the semantic-event binding (the NORMAL execution binding). */
export const MES_SEMANTIC_EVENT_BINDING_KEYS: readonly string[] = [
  'execution_mode',
  'authority_refs',
  'git_basis',
  'authorized_execution_basis',
  'evidence_binding',
];

/**
 * One owner-declared nested member of a payload / binding value: its name plus
 * the metadata the owner declaration really carries (requiredness, closed enum
 * values, closed sub-members, snake/camel aliases). The shape query renders
 * exactly this metadata — it never invents a second presence table
 * (contracts §1.1 嵌套闭集条款).
 */
export interface MesSemanticEventNestedFieldDeclaration {
  readonly name: string;
  /**
   * Declared requiredness of the nested member: a literal verdict, the query's
   * `conditional` marker (the owner validator decides per request), or the
   * family's own presence condition function (e.g. the `carrying_*` rule).
   */
  readonly presence: 'required' | 'optional' | 'conditional' | EnvelopePresenceCondition;
  readonly kind: EnvelopeValueRule;
  /** Snake/camel aliases the family handler accepts for this field (pick order). */
  readonly aliases?: readonly string[];
  /** Closed sub-members of this field's value. */
  readonly members?: readonly MesSemanticEventNestedFieldDeclaration[];
  /** Whether `members` describes the object value or every list element. */
  readonly members_form?: 'object' | 'list-element';
}

/**
 * A payload-layer declaration link (contracts §1.1 owner table `mes-materialize`
 * row + 嵌套闭集条款 ①③): the catalog entry names WHICH owner declaration
 * describes a payload field. Two forms — `nested` (the declaration describes ONE
 * payload field's closed sub-members, e.g. `integration_result`) and
 * `attributes` (the declaration declares presence / enum metadata for the
 * payload fields carrying the same names, e.g. the `carrying_*` condition). No
 * field list is copied here.
 */
export interface MesSemanticEventPayloadFieldDeclaration {
  /** The payload caller field whose VALUE the `nested` form describes. */
  readonly field?: string;
  /** Closed sub-members of that field's value (nested form). */
  readonly nested?: readonly MesSemanticEventNestedFieldDeclaration[];
  /** Flat owner declaration matched by payload field name (attributes form). */
  readonly attributes?: readonly EnvelopeFieldDeclaration[];
  /** Owner-declared notes rendered verbatim on the payload layer. */
  readonly layer_notes?: readonly string[];
}

/** One binding-layer declaration link (same owner row / 嵌套闭集条款 ②). */
export interface MesSemanticEventBindingNestedFieldDeclaration {
  readonly field: string;
  readonly nested: readonly MesSemanticEventNestedFieldDeclaration[];
}

/**
 * Name-only nested members: the binding owners declare the closed NAME set and
 * leave per-request requiredness to their own validators (the query reports
 * `conditional` with that note instead of a second presence table).
 */
function nestedNameFields(names: readonly string[]): MesSemanticEventNestedFieldDeclaration[] {
  const declarations: MesSemanticEventNestedFieldDeclaration[] = [];
  for (const name of names) declarations.push({ name, presence: 'conditional', kind: { kind: 'string' } });
  return declarations;
}

/**
 * The binding layer's nested closed sets (contracts §1.1 嵌套闭集条款 ②):
 * `git_basis` / `authorized_execution_basis` / `evidence_binding` including the
 * `evidence_refs` element and the `subject` sub-fields. EVERY member name is
 * derived from the owner declaration the owner table lists (`MES_GIT_BASIS_FIELDS`
 * / `AUTHORIZED_EXECUTION_BASIS_FIELDS` / `MES_EVIDENCE_*`); this array holds no
 * second hand-written copy.
 */
export const MES_SEMANTIC_EVENT_BINDING_NESTED_FIELDS: readonly MesSemanticEventBindingNestedFieldDeclaration[] = [
  { field: 'git_basis', nested: nestedNameFields(MES_GIT_BASIS_FIELDS) },
  { field: 'authorized_execution_basis', nested: nestedNameFields(AUTHORIZED_EXECUTION_BASIS_FIELDS) },
  {
    field: 'evidence_binding',
    nested: [
      {
        name: MES_EVIDENCE_BINDING_KEYS[0],
        presence: 'conditional',
        kind: { kind: 'string' },
        members: nestedNameFields(MES_EVIDENCE_REF_KEYS),
        members_form: 'list-element',
      },
      {
        name: MES_EVIDENCE_BINDING_KEYS[1],
        presence: 'conditional',
        kind: { kind: 'string' },
        members: nestedNameFields(MES_EVIDENCE_SUBJECT_KEYS),
        members_form: 'object',
      },
    ],
  },
];

/**
 * Brain-confirmed authorized execution basis (.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership /
 * E2E-19): the accepted Plan text basis A is used ONLY to read and verify the
 * exact accepted Plan blob; the execution basis is the code baseline the Brain
 * explicitly confirms carries the required, already-accepted dependency
 * outputs. It is never defaulted to the repository's latest HEAD.
 *
 * `dependency_output_refs` cites the re-readable reliable acceptance records
 * the Brain relies on (an accepted producer `TASK_COMPLETE` / durable `result`
 * ref, or an accepted `EXISTING_SEAM` verification basis). The set is SEPARATE
 * from the Slice's real required dependency set: it may be EMPTY when that set
 * is empty (a root Slice with no dependencies needs no output citations — the
 * explicit authorization + the actual checked-out basis carry the proof); when
 * citations ARE present, the Runtime verifies each is re-readable and reliable.
 * The Runtime CLOSES the lane's REAL required basis dependency set (the
 * accepted-Plan cross-Slice edges PLUS the same-Slice EXISTING_SEAM edges of
 * its IMPLEMENTATION_MISSING Tasks) through the same owner at lane.start — for
 * BOTH the normal A == B path and an explicit A ≠ B authorization (A == B
 * needs no extra authorization object but never proves the required
 * dependencies are available) — an empty required set is legal, only
 * same-Slice IMPLEMENTATION_MISSING future outputs are never lane-start
 * prerequisites, and caller citations never substitute for the required set.
 * The successor barrier still enforces every real dependency edge of the
 * accepted Plan at `execute.task.start`. WHICH outputs satisfy the Slice stays
 * the Brain's business judgement (§2.0); an unavailable citation is a
 * typed no-write, and unrelated citations never replace required dependencies.
 */
export interface MesAuthorizedExecutionBasis {
  readonly head: string;
  readonly dependency_output_refs: readonly string[];
  /**
   * (Framework Maintenance C2 ①) Optional RAW reliable-impact facts for an older
   * accepted-Plan generation among the cited dependency outputs
   * (`ClassifySliceProofImpactInput`). The lane re-closes them against its own
   * current binding and delegates the carry/invalidate decision to the ONE
   * impact owner — never a caller carry-list / boolean / reuse credential.
   */
  readonly replan_impact?: unknown;
}

/** The event-level execution binding: NORMAL only (MES_MAINTENANCE never writes MES). */
export interface MesSemanticEventBinding {
  readonly execution_mode: 'NORMAL';
  readonly authority_refs: readonly string[];
  readonly git_basis?: MesGitBasis;
  /**
   * Explicit Brain-confirmed execution basis. REQUIRED when the mechanical lane
   * `git_basis.head` differs from the accepted Plan text basis A; then it must
   * name that exact head and cite its re-readable accepted dependency outputs
   * (the citation set may be empty when the Slice's required dependency set is
   * empty — authorization and the real dependency set are separate).
   * Omitted when the execution basis IS the Plan text basis (`git_basis.head`
   * equals A) — the accepted generation already authorizes that head. Whether
   * or not an explicit authorization is present, the lane's REAL required
   * basis dependency set is closed through the ONE dependency-satisfaction
   * owner at lane.start: A == B needs no extra authorization object, but it
   * never proves the required dependencies are available.
   */
  readonly authorized_execution_basis?: MesAuthorizedExecutionBasis;
  /**
   * Optional closed explicit evidence binding (owner:
   * `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner` —
   * subfields: `evidence_refs` + `subject`). ONLY when explicitly provided:
   * handler context and the transaction validation baseline are extended with
   * the trusted relation set derived from the named exact Evidence refs
   * (in-memory, deterministic, NEVER persisted), and MES persistence is
   * limited to the Execute family. Absent → byte-identical existing behavior
   * (no implicit/default/auto-detect path, no env switch).
   */
  readonly evidence_binding?: MesEvidenceBinding;
}

/**
 * One high-level semantic event.
 *
 * `payload` is closed to the selected catalog entry's caller-owned fields; the
 * materializer rejects unknown fields, Runtime-derived identity/relation fields
 * and the global durable-plumbing fields before any state is read.
 */
export interface MesSemanticEvent {
  readonly event_kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly binding: MesSemanticEventBinding;
}

/** Whether a durable output kind is immutable history or a legal in-place update. */
export const MES_SEMANTIC_EVENT_OUTPUT_MUTABILITIES = ['immutable', 'mutable'] as const;
export type MesSemanticEventOutputMutability = (typeof MES_SEMANTIC_EVENT_OUTPUT_MUTABILITIES)[number];

/** One durable output of an event family (a fact kind it is allowed to materialize). */
export interface MesSemanticEventOutput {
  readonly fact_kind: MesFactKind;
  readonly mutability: MesSemanticEventOutputMutability;
}

/**
 * The mechanical catalog entry of one event family. Every field is machine
 * data consumed by the materializer, the adapter and the table-driven tests.
 */
export interface MesSemanticEventCatalogEntry {
  readonly event_kind: string;
  /** Closed caller-owned payload fields (everything else is rejected). */
  readonly caller_fields: readonly string[];
  /** Caller-owned fields that MUST be present. */
  readonly required_caller_fields: readonly string[];
  /** Durable identity/relation fields Runtime derives (never caller-supplied). */
  readonly runtime_derived_fields: readonly string[];
  /** Durable outputs this family is allowed to materialize. */
  readonly durable_outputs: readonly MesSemanticEventOutput[];
  /** Reused Runtime oracles / builders (composition, not re-implementation). */
  readonly reused_oracles: readonly string[];
  /** Additional family-specific caller fields that MUST be rejected. */
  readonly forbidden_caller_fields: readonly string[];
  /** Typed no-write failure codes this family can raise. */
  readonly failure_codes: readonly string[];
  /** Stable semantic source identity used to reconstruct the same durable output on replay. */
  readonly replay_identity: readonly string[];
  /** Deterministic field canonicalization rules applied before materialization. */
  readonly canonicalization: readonly string[];
  /** Owner payload declaration links (nested closed sets / conditional presence metadata). */
  readonly payload_field_declarations?: readonly MesSemanticEventPayloadFieldDeclaration[];
}

/** The durable fact delta one handler derives from the event + current state. */
export interface MesSemanticEventMaterialization {
  readonly facts: readonly MesFactEnvelope[];
  /** Forwarded to the transaction for new/changed `task` facts (store write-through). */
  readonly acceptedPlanTaskGraph?: unknown;
  /**
   * Optional family-produced non-durable control envelope (e.g. the closed
   * TASK_RESULT_ACK). Brain never supplies raw durableFacts; the handler
   * builds it over the durable facts it derived. Returned verbatim in the
   * narrow materialization result.
   */
  readonly ack?: unknown;
  /**
   * (S21-A-T02 / REQ-2①) Optional family-produced NON-DURABLE derived control
   * content: the per-Task JIT Read Set `execute.task.start` derived from the
   * digest-verified accepted Plan through the ONE derivation entry. It is the
   * packet family's construct/validate object, forwarded VERBATIM (never
   * re-serialized into a second projection); it is never durable, never a
   * route / next action, and it is ABSENT on the graph-only path (a Task whose
   * accepted-Plan structure declares no `execution_scope`).
   */
  readonly jitReadSet?: unknown;
  /**
   * (S72-A-T01 / PO-S72-A-03, acceptance E2E-85) Optional family-produced
   * NON-DURABLE ready-selection description: for EVERY candidate Task of the
   * stable accepted-Plan order, whether it is the selected ready Task and the
   * CLOSED typed reason (`describeReadySelection`, the SAME owner
   * `selectNextReadyTask` projects). It carries no route / next action, is never
   * durable and is absent on the replay path.
   */
  readonly describeReadySelection?: unknown;
}

/** Read-only context handed to a family handler (the single current-state read). */
export interface MesSemanticEventMaterializationContext {
  readonly current: readonly MesFactEnvelope[];
  /**
   * (S42-A-T01 / PO-S42-A-04) INTERNAL exact-replay channel: the materializer
   * supplies ONE already-CLOSED delivery cycle ONLY after proving that every
   * fact the family derives for that cycle already exists byte-identically in
   * the durable snapshot. It never opens a write: the derived facts must be a
   * byte-identical superset of durable facts, so a new identity on a closed
   * cycle still fails with the family's original "no open delivery cycle"
   * no-write. Never caller-supplied, never persisted, never a second closedness
   * owner (cycle.ts stays the only one).
   */
  readonly replayCycle?: string;
  /**
   * Canonical project root of the runtime. Families that read the accepted
   * Plan blob at a durable Git basis (lane start) need this to locate the
   * repo; families that never touch Git ignore it.
   */
  readonly root?: string;
}

/**
 * One family handler: derives the durable fact delta from the accepted event and
 * the current root-bound durable state. It must not select route/next action,
 * must not persist anything itself, and must reject an unresolvable current
 * relation as a typed no-write.
 */
export type MesSemanticEventHandler = (
  event: MesSemanticEvent,
  context: MesSemanticEventMaterializationContext,
) => MesSemanticEventMaterialization;

/** The ONE catalog shape: entries and handlers are in 1:1 correspondence. */
export interface MesSemanticEventCatalog {
  readonly entries: ReadonlyMap<string, MesSemanticEventCatalogEntry>;
  readonly handlers: ReadonlyMap<string, MesSemanticEventHandler>;
  readonly eventKinds: readonly string[];
}

/**
 * Build a catalog from entries + handlers, enforcing the mechanical
 * invariants: unique event kinds, a handler for every entry and an entry for
 * every handler, and no caller field that collides with the global
 * durable-plumbing rejection set or the family's own forbidden set.
 */
export function buildMesSemanticEventCatalog(
  entries: readonly MesSemanticEventCatalogEntry[],
  handlers: ReadonlyMap<string, MesSemanticEventHandler>,
): MesSemanticEventCatalog {
  const byKind = new Map<string, MesSemanticEventCatalogEntry>();
  for (const entry of entries) {
    if (typeof entry.event_kind !== 'string' || entry.event_kind.length === 0) {
      throw new Error('semantic-event catalog entry must carry a non-empty event_kind');
    }
    if (byKind.has(entry.event_kind)) {
      throw new Error(`duplicate semantic-event catalog entry: ${entry.event_kind}`);
    }
    if (!handlers.has(entry.event_kind)) {
      throw new Error(`semantic-event catalog entry ${entry.event_kind} has no handler`);
    }
    for (const field of entry.caller_fields) {
      if (MES_FORBIDDEN_CALLER_FIELDS.includes(field) || entry.forbidden_caller_fields.includes(field)) {
        throw new Error(
          `semantic-event catalog entry ${entry.event_kind} declares caller field ${field} which is forbidden`,
        );
      }
    }
    byKind.set(entry.event_kind, entry);
  }
  for (const kind of handlers.keys()) {
    if (!byKind.has(kind)) {
      throw new Error(`semantic-event handler ${kind} has no catalog entry`);
    }
  }
  return { entries: byKind, handlers, eventKinds: [...byKind.keys()] };
}

/**
 * The ONE mechanical semantic-event catalog.
 *
 * Event families are added one bounded remediation commit at a time (each
 * family = one catalog entry + one handler + table-driven deterministic-replay
 * tests). Until a family is registered here, the shared adapter fails closed
 * with a typed `unsupported-event-kind` no-write instead of guessing a durable
 * mapping — the seam exists before the families, never the other way round.
 */
const MES_SEMANTIC_EVENT_CATALOG_ENTRIES: readonly MesSemanticEventCatalogEntry[] = [
  PLANNING_ACCEPTANCE_ENTRY,
  LANE_START_ENTRY,
  TASK_RESULT_ACCEPT_ENTRY,
  TASK_START_ENTRY,
  CV_RESULT_ENTRY,
  FINDING_DISPOSITION_ENTRY,
  GIT_CANDIDATE_ENTRY,
  GIT_INTEGRATION_ENTRY,
  GIT_CLEANUP_ENTRY,
  STAGE_REVIEW_ENTRY,
  PROJECT_READY_ENTRY,
  HUMAN_REQUIRED_RESOLUTION_ENTRY,
  INTEGRATION_FAILURE_ENTRY,
];

const MES_SEMANTIC_EVENT_HANDLERS: ReadonlyMap<string, MesSemanticEventHandler> = new Map<
  string,
  MesSemanticEventHandler
>([
  [PLANNING_ACCEPTANCE_EVENT_KIND, planningAcceptanceHandler],
  [LANE_START_EVENT_KIND, laneStartHandler],
  [TASK_RESULT_ACCEPT_EVENT_KIND, taskResultAcceptHandler],
  [TASK_START_EVENT_KIND, taskStartHandler],
  [CV_RESULT_EVENT_KIND, cvResultHandler],
  [FINDING_DISPOSITION_EVENT_KIND, findingDispositionHandler],
  [GIT_CANDIDATE_EVENT_KIND, gitCandidateHandler],
  [GIT_INTEGRATION_EVENT_KIND, gitIntegrationHandler],
  [GIT_CLEANUP_EVENT_KIND, gitCleanupHandler],
  [STAGE_REVIEW_EVENT_KIND, stageReviewHandler],
  [PROJECT_READY_EVENT_KIND, projectReadyHandler],
  [HUMAN_REQUIRED_RESOLUTION_EVENT_KIND, humanRequiredResolutionHandler],
  [INTEGRATION_FAILURE_EVENT_KIND, integrationFailureHandler],
]);

export const MES_SEMANTIC_EVENT_CATALOG: MesSemanticEventCatalog = buildMesSemanticEventCatalog(
  MES_SEMANTIC_EVENT_CATALOG_ENTRIES,
  MES_SEMANTIC_EVENT_HANDLERS,
);
