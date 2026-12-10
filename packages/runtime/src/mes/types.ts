/**
 * @proofloop/runtime — MES durable fact envelope & fact-kind binding types
 * (S01-A-T01).
 *
 * The minimal closed-set, versioned MES fact envelope for the S01
 * persistence seam. Only the fact kinds S01 writes and re-reads are part of
 * the closed set: Project / Stage / Plan binding / Work / Result / Git,
 * plus the NORMAL planning durable facts (S02-B-T01):
 * planning_verification_result / plan_acceptance.
 *
 * Schema semantics are owned by the MES Contract
 * (.agents/contracts/brain/automation/mes.md) and the Framework MES binding owner (.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity);
 * this module only defines the machine shape — it does not copy Authority
 * prose, does not create a second state machine, and carries no
 * Receipt/Manifest/Gate semantics (STATIC-05/13/14).
 */
import type { VNextSchemaVersion } from '@proofloop/kernel';

/**
 * Closed per-PO refutation statuses of a NORMAL Slice-level CV `result` fact
 * (S62-E; code-verifier template §逐 PO 反驳). DECLARED ONCE HERE — the durable
 * envelope is what carries the record, so the durable schema owner holds the
 * closed set, and the CV-side same-source entry
 * (`envelope/worker-cv-family.ts` `CV_PO_REFUTATION_STATUSES` /
 * `CV_PO_REFUTATION_SCHEMA`) re-exports this SAME tuple instead of declaring a
 * second copy.
 */
export const CV_PO_REFUTATION_STATUSES = ['VERIFIED', 'FAILED'] as const;
export type CvPoRefutationStatus = (typeof CV_PO_REFUTATION_STATUSES)[number];

/** One per-PO refutation record of a CV `result` fact (one per bound PO). */
export interface CvPoRefutation {
  readonly po_id: string;
  readonly status: CvPoRefutationStatus;
}

/** Versioned MES fact envelope schema version (vNext, `2`). */
export const MES_SCHEMA_VERSION: VNextSchemaVersion = 2;

/**
 * Closed set of MES fact kinds covered by the persistence seam.
 * Matches the fact categories the MES Contract exposes; any other kind is
 * unknown and fails closed. S02 adds the two NORMAL planning durable kinds
 * (.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession): the pre-accept SPV verdict fact and the promoted
 * acceptance fact.
 */
export const MES_FACT_KINDS = [
  'project',
  'stage',
  'plan_binding',
  'planning_verification_result',
  'plan_acceptance',
  'work',
  'result',
  'git',
  'task',
  'finding',
  'finding_disposition',
  // Brain-owned disaster recovery baseline (tech-spec recovery contract).
  'recovery_baseline',
  // S04-A-T01 terminal fact: all planned Stages accepted → PROJECT_READY
  // (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness / acceptance E2E-06).
  'project_ready',
  // A4: Brain-owned Finding-level HUMAN_REQUIRED condition resolution
  // (.agents/contracts/brain/automation/runtime.md#/entities/human-required-condition; the ONLY durable close for a HUMAN_REQUIRED
  // condition). Immutable durable kind; REPLAN target fresh PA must be
  // materialized in the same semantic transaction (atomic causal rule).
  'human_required_resolution',
  // (S86-A-T01 / ADR-059 / contracts §2.6「零新增」例外二) The ONE minimal
  // delivery-cycle identity anchor: no scope, no plan_binding, only the
  // envelope-level `delivery_cycle_id` (deterministic fact_id, one per cycle).
  // It is cycle-level bookkeeping written by Runtime after the cycle's first
  // planning Evidence publish commit — NOT an Execute carrier, NOT a
  // per-Stage tuple, NOT a second currentness resolver.
  'cycle_anchor',
] as const;
export type MesFactKind = (typeof MES_FACT_KINDS)[number];
/** Closed plan-binding stages: pre-accept candidate vs promoted accepted. */
export const MES_PLAN_BINDING_STAGES = ['candidate', 'accepted'] as const;
export type MesPlanBindingStage = (typeof MES_PLAN_BINDING_STAGES)[number];

/** Closed SPV verdicts a candidate planning-verification result can carry. */
export const MES_PLAN_VERDICTS = ['PLAN_READY', 'FINDINGS', 'BLOCKED'] as const;
export type MesPlanVerdict = (typeof MES_PLAN_VERDICTS)[number];

/** Only Brain/Host writes MES facts; Agent narrative never does. */
export const MES_CREATED_BY = ['brain'] as const;
export type MesCreatedBy = (typeof MES_CREATED_BY)[number];
/** Closed disaster recovery pre-image status. */
export const MES_RECOVERY_PREIMAGE_STATUSES = ['UNRECOVERABLE'] as const;
export type MesRecoveryPreimageStatus = (typeof MES_RECOVERY_PREIMAGE_STATUSES)[number];

/** Canonical Slice ID shape (e.g. `S01-A`). */
export const MES_SLICE_ID_RE = /^S\d+-[A-Z]+$/;

/** Canonical Task ID shape (e.g. `S01-A-T01`). */
export const MES_TASK_ID_RE = /^S\d+-[A-Z]+-T\d+$/;


/**
 * Closed per-task execution statuses (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness). The projection
 * only VALIDATES these values, never derives or migrates them (HP-001).
 */
export const MES_TASK_STATUSES = [
  'PLANNED',
  'IN_PROGRESS',
  'TASK_RESULT_SUBMITTED',
  'TASK_COMPLETE',
] as const;
export type MesTaskStatus = (typeof MES_TASK_STATUSES)[number];

/** Closed verifier verdicts a finding fact can carry (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract). */
export const MES_VERIFIER_VERDICTS = ['PASS', 'FINDINGS', 'BLOCKED'] as const;
export type MesVerifierVerdict = (typeof MES_VERIFIER_VERDICTS)[number];

/** Closed Brain finding dispositions (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract). */
export const MES_FINDING_DISPOSITIONS = ['ACCEPTED', 'VERIFIER_OVERREACH'] as const;
export type MesFindingDisposition = (typeof MES_FINDING_DISPOSITIONS)[number];

/**
 * Closed carrying-binding set of a non-blocking finding disposition
 * (S112-A-T01 / PO-S112-A-02; B3 / STATIC-28 supplement,
 * `tech-spec/acceptance.md#/entities/E2E-20`): the disposition either binds a
 * re-readable carrying obligation, or explicitly does not carry (with its
 * reason). A retired `backlog` value is not a carrying binding — a later-Stage
 * note carries no obligation, so it closes neither the disposition nor a repair.
 */
export const MES_FINDING_DISPOSITION_CARRYING_BINDINGS = ['obligation', 'not_carried'] as const;
export type FindingDispositionCarryingBinding = (typeof MES_FINDING_DISPOSITION_CARRYING_BINDINGS)[number];

/** Closed route codes (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract: IMPLEMENTATION_DEFECT | PLAN_GAP | AUTHORITY_GAP | TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | USER_DECISION_REQUIRED | EVIDENCE_GAP). */
export const MES_ROUTE_CODES = [
  'IMPLEMENTATION_DEFECT',
  'PLAN_GAP',
  'AUTHORITY_GAP',
  'TECHNICAL_UNKNOWN',
  'RUNTIME_BLOCKER',
  'USER_DECISION_REQUIRED',
  'EVIDENCE_GAP',
] as const;
export type MesRouteCode = (typeof MES_ROUTE_CODES)[number];

/** Closed resume targets (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract). */
export const MES_RESUME_TARGETS = [
  'producer',
  'planner',
  'authority-owner',
  'research',
  'recovery',
  'verifier-lane',
] as const;
export type MesResumeTarget = (typeof MES_RESUME_TARGETS)[number];

/** Closed HUMAN_REQUIRED condition resolution kinds (A4 / .agents/contracts/brain/automation/runtime.md#/entities/human-required-condition). */
export const MES_RESOLUTION_KINDS = ['REPLAN', 'RESUME'] as const;
export type MesResolutionKind = (typeof MES_RESOLUTION_KINDS)[number];

/** Closed git execute payload subkinds (S03-A-T01). */
export const MES_GIT_SUBKINDS = ['candidate', 'integration', 'cleanup'] as const;
export type MesGitSubkind = (typeof MES_GIT_SUBKINDS)[number];
/**
 * Fact scope: `stage_id` is required where the fact is Stage-scoped;
 * `slice_id` / `task_id` are optional refinements. Stage IDs use the shared
 * canonical `^S\d+$` rule (kernel); slice/task IDs use the shapes above.
 */
export interface MesScope {
  readonly stage_id: string;
  readonly slice_id?: string;
  readonly task_id?: string;
}

/**
 * Git basis carried by execution- and Git-bound facts. `head` is the raw
 * `git rev-parse HEAD` output; `worktree` is the root-relative worktree.
 */
export interface MesGitBasis {
  readonly head: string;
  readonly branch: string;
  readonly worktree: string;
}

/**
 * Closed fields a `git_basis` object may carry (S84-A-T01 / PO-S84-A-04;
 * contracts §1.1 owner table `mes-materialize` row). ONE declaration consumed
 * by all three enforcement points — the durable fact schema (`validate.ts`),
 * the bootstrap seed/read shape (`bootstrap.ts`) and the successor-barrier lane
 * binding (`execute/successor-barrier.ts`) — plus the shape query's nested
 * renderer. The order is the validation order (head / branch / worktree), so
 * every enforcement point keeps its exact existing error text.
 */
export const MES_GIT_BASIS_FIELDS = ['head', 'branch', 'worktree'] as const;

/**
 * Closed fields an `authorized_execution_basis` object may carry (same owner
 * row; `head` + the cited `dependency_output_refs`, optionally the RAW replan
 * impact facts). `semantic-event-lane.ts`'s lane-family validation consumes
 * this declaration as its closed key set.
 */
export const AUTHORIZED_EXECUTION_BASIS_FIELDS = ['head', 'dependency_output_refs', 'replan_impact'] as const;

/**
 * Git basis of a NORMAL Planning durable fact (`planning_verification_result`
 * / `plan_acceptance`). The durable Planning shape is HEAD-ONLY
 * (.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-
 * succession): the only durable carrier (the Evidence unit) has no branch /
 * worktree, so a rebuild must never inject placeholder values. `head` is the
 * verified candidate commit/ref. A retained legacy complete triple stays
 * readable through the validator; new writes carry the head only.
 */
export interface MesPlanningGitBasis {
  readonly head: string;
}


/**
 * Fact-kind-appropriate Plan binding (.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity binding
 * `accepted_plan_ref` MUST be present and `null`. `accepted` is the promoted
 * Plan: `accepted_plan_ref` non-null, `source_candidate_plan_ref` MUST equal
 * the promoted ref, and a `verification_result_ref` is required.
 */
export type MesPlanBinding =
  | {
      readonly binding_stage: 'candidate';
      readonly candidate_plan_ref: string;
      /**
       * (S05) Closed opaque NORMAL delivery-cycle identity (contracts
       * §2.2.2 / mes.md / architecture delivery-cycle-semantics). Optional at
       * the schema level so legacy retained plan bindings that lack it keep
       * rehydrating byte-equivalently as history-only without upgrade; when
       * present it must be a non-empty opaque string without control
       * characters (validated in validate.ts / binding.ts).
       */
      readonly delivery_cycle_id?: string;
      readonly accepted_plan_ref: null;
      readonly verdict: MesPlanVerdict;
      readonly plan_digest?: string;
    }
  | {
      readonly binding_stage: 'accepted';
      readonly accepted_plan_ref: string;
      readonly source_candidate_plan_ref: string;
      readonly verification_result_ref: string;
      readonly plan_digest?: string;
      /**
       * (S05) Closed opaque NORMAL delivery-cycle identity (contracts
       * §2.2.2 / mes.md / architecture delivery-cycle-semantics). Optional at
       * the schema level so legacy retained plan bindings that lack it keep
       * rehydrating byte-equivalently as history-only without upgrade; when
       * present it must be a non-empty opaque string without control
       * characters (validated in validate.ts / binding.ts). Promotion
       * preserves the candidate's cycle (promotePlanReadyToAccepted).
       */
      readonly delivery_cycle_id?: string;
    };

/**
 * The versioned MES fact envelope. Every fact answers: what happened
 * (fact_kind), to which scope (scope), under which fact-kind-appropriate
 * Plan binding / work identity (plan_binding / work_id), against which Git
 * basis (git_basis), and which durable ref supports it (result_ref).
 */
export interface MesFactEnvelope {
  readonly schema_version: VNextSchemaVersion;
  readonly fact_id: string;
  readonly fact_kind: MesFactKind;
  readonly created_by: MesCreatedBy;
  readonly authority_refs: string[];
  readonly scope?: MesScope;
  readonly work_id?: string;
  readonly result_ref?: string;
  readonly plan_binding?: MesPlanBinding;
  /**
   * Fact-kind-appropriate Git basis. The shared view stays the complete
   * `MesGitBasis` so every non-Planning consumer is unchanged; a NORMAL
   * Planning fact (`planning_verification_result` / `plan_acceptance`) carries
   * the head-only `MesPlanningGitBasis` VALUE, produced only through
   * `planningDurableGitBasis` and enforced by `planningGitBasisShapeError`.
   */
  readonly git_basis?: MesGitBasis;
  /**
   * Verifier role of the pre-accept SPV reply (.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession YAML
   * `verifier_role`). Exactly the `planning_verification_result` fact kind
   * carries it; every other kind fails closed on it.
   */
  readonly verifier_role?: string;
  /**
   * SPV dispatch token of the pre-accept reply (.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession YAML
   * `action_token`). Exactly the `planning_verification_result` fact kind
   * carries it; every other kind fails closed on it.
   */
  readonly action_token?: string;
  /**
   * Closed per-kind Execute payload fields (S03-A-T01). Each field is
   * optional at the envelope level and REQUIRED/validated per fact kind by
   * the kind validator — unknown kinds, non-closed values and transport /
   * session metadata (Agent Name, pane, Link message id, sent/idle/done,
   * next_task_id / next_action / route / reasoning) fail closed.
   */

  // `task` kind (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness): closed task status + canonical task-id
  // dependency/blocked set. depends_on_task_ids must exactly equal the
  // accepted-Plan dependency edge set (validated against the brand-bound
  // accepted_plan_task_graph at the store boundary).
  readonly task_status?: MesTaskStatus;
  readonly depends_on_task_ids?: string[];
  readonly blocked_by_task_id?: string;

  // `result` kind (S03-A-T01): closed opaque result_id (durable replay /
  // conflict key) + closed result_payload_digest (64-hex payload key);
  // legacy S01 result facts (is_legacy_s01_result) omit both.
  readonly result_id?: string;
  readonly result_payload_digest?: string;
  /**
   * (S21-D-T01 / REQ-5, tech-spec/contracts.md §2.6 unique authorized
   * exception) Basis-version proof of a NEW NORMAL Slice-level CV `result`
   * fact: the canonical SHA-256 (`sha256(canonicalStringify({head, tree}))`)
   * over the recorded `head` and the CONTROLLED SNAPSHOT TREE of the lane
   * worktree — an isolated temporary index (`GIT_INDEX_FILE`) does
   * `read-tree <head>` + `add -A` (so an ADDED/untracked file, a MODIFICATION,
   * a DELETION and a FILE MODE change are all covered; `.gitignore` is
   * respected) + `write-tree`, never touching the real index / worktree / ref.
   *
   * It is Runtime-derived (a caller value is never adopted), it participates
   * in the replay identity of NEW CV facts (so the SAME HEAD with a different
   * controlled diff is distinguishable), and it is mechanically interlocked
   * with the REQUIRED `gitBasis.diffRef` product by CONTENT: the patch applied
   * to the recorded `head` tree must reproduce the SAME tree.
   *
   * Optional: historical CV facts lack it and stay readable byte-identically
   * (their replay is idempotent and never back-fills the field), but such a
   * fact cannot by itself become the new current CV PASS basis. Only a NORMAL
   * Slice-scoped CV `result` fact may carry it.
   */
  readonly basis_diff_digest?: string;
  /**
   * (S62-E per-PO refutation closure) The per-PO refutation record of a NEW
   * NORMAL Slice-level CV `result` fact: ONE closed `VERIFIED | FAILED` entry
   * per PO bound by the dispatch, in dispatch order (same-source declaration:
   * `envelope/worker-cv-family.ts` `CV_PO_REFUTATION_SCHEMA` /
   * `deriveCvPoRefutations`). The materializer re-derives the record from the
   * accepted Plan's bound PO pointers plus the result's obligation-level lists;
   * a submission that does not cover every bound PO is a typed no-write.
   *
   * Optional: historical / legacy-generation CV facts lack it and stay readable
   * byte-identically (their replay never back-fills the field), and a dispatch
   * that binds no PO pointer writes exactly the pre-patch fact.
   */
  readonly po_refutations?: readonly CvPoRefutation[];

  // `changed_files` (Framework Maintenance C2): the producer's ACTUAL output
  // record — the canonical root-relative paths the Worker produced. Carried by
  // an accepted `result` fact (Task output) and by a candidate / integration
  // `git` fact (Slice published output). It is the physical basis a consumer
  // execution basis must CONTAIN; it is not a reuse license, and an absent
  // field keeps retained/legacy facts rehydrating.
  readonly changed_files?: string[];
  // `changed_file_digests` (Framework Maintenance C2 ② / ④): the Runtime-observed
  // CONTENT anchors for the `changed_files` produced by a Worker Task. Carried
  // by an accepted `result` fact ONLY, parallel (same length / same order) to
  // `changed_files`; each entry is the 64-char lowercase hex SHA-256 of the
  // file's exact bytes as the Runtime actually read them from the real lane
  // worktree at acceptance time, or `null` for a legally DELETED output (the path
  // was ABSENT from the real lane worktree). It is a Runtime-observed fact (never
  // caller-supplied) and the physical proof a consumer re-reads: a file whose
  // current bytes no longer hash to this anchor, whose lane worktree is not at the
  // recorded basis, or whose recorded deletion is contradicted by a present file,
  // is NOT available. Absent on legacy facts → the output is never assumed proven;
  // the digest is not a reuse license and not a second store.
  readonly changed_file_digests?: (string | null)[];
  // `git` kind (S03-A-T01): closed execute payload consumed by ACK replay
  // and INTEGRATED / cleanup fact projection.
  readonly git_subkind?: MesGitSubkind;
  readonly candidate_ref?: string;
  readonly candidate_base_ref?: string;
  readonly commit_sha?: string;

  // `finding` kind (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract): verifier closed verdict + claim.
  readonly verifier_verdict?: MesVerifierVerdict;
  readonly finding_evidence_refs?: string[];
  readonly claimed_route_code?: MesRouteCode;

  // `finding_disposition` kind (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract YAML, Brain-owned).
  readonly disposition_ref?: string;
  readonly finding_ref?: string;
  readonly finding_disposition?: MesFindingDisposition;
  readonly accepted_route_code?: MesRouteCode | null;
  readonly basis_refs?: string[];
  readonly reason?: string;
  readonly resume_target?: MesResumeTarget;
  /**
   * B3 carrying binding of a non-blocking finding disposition
   * (`tech-spec/contracts.md` §2.2.3 increment / STATIC-28 supplement): the
   * concrete obligation the finding is carried by, or an
   * explicit `not_carried` with its reason — written in the SAME disposition
   * transaction. Optional at the fact layer so historical dispositions stay
   * readable under their original compatibility rules; the writer seams
   * (`validateFindingDisposition` / `buildFindingDisposition` /
   * `finding.disposition`) require it for every ACCEPTED disposition.
   */
  readonly carrying_binding?: FindingDispositionCarryingBinding;
  readonly carrying_target_ref?: string;
  readonly carrying_owner?: string;
  readonly carrying_stage?: string;
  readonly carrying_reason?: string;

  // `human_required_resolution` kind (A4 / .agents/contracts/brain/automation/runtime.md#/entities/human-required-condition): Brain-owned
  // Finding-level HUMAN_REQUIRED condition closure. REPLAN requires an exact
  // fresh PA target materialized in the same semantic transaction; RESUME
  // forbids any Plan target (the resolution record itself is the closure
  // evidence).
  readonly source_finding_ref?: string;
  readonly source_disposition_ref?: string;
  readonly resolution_kind?: MesResolutionKind;
  readonly resolution_plan_acceptance_ref?: string;

  /**
   * `project_ready` kind (S04-A-T01 / .agents/contracts/brain/automation/execution.md#/entities/stage-readiness, acceptance
   * E2E-06): closed terminal payload — the canonical `^S\d+$` planned
   * Stage-ID set (non-empty, de-duplicated, ascending stable). The Brain
   * obtains the planned set from the active Project Stage Map; MES never
   * reads or generates the Map.
   */
  readonly planned_stage_ids?: string[];
  /**
   * (S05-A-T01) Top-level closed opaque NORMAL delivery-cycle identity
   * (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness / architecture delivery-cycle-semantics "Field
   * placement is closed"): EXACTLY the `project_ready` terminal fact
   * carries it at the envelope TOP LEVEL (the terminal still rejects
   * `scope` / `work_id` / `result_ref` / `plan_binding` inheritance,
   * E2E-06). Every other fact kind is plan-bound — the cycle lives INSIDE
   * `plan_binding` (validated by the per-kind position rule in validate.ts
   * / binding.ts), or is absent for recovery_baseline / legacy history.
   * Optional at the schema level so legacy seed/retained terminal facts
   * that lack it keep rehydrating byte-equivalently as history-only; when
   * present it must be a non-empty opaque string without control
   * characters.
   */
  readonly delivery_cycle_id?: string;
  /**
   * (S06-D-T01) Top-level closed NORMAL terminal successor edge
   * (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness / current-terminal-currentness-oracle / architecture
   * delivery-cycle-semantics, STATIC-30 / E2E-23): EXACTLY the `project_ready`
   * terminal fact carries it at the envelope TOP LEVEL, and only together with
   * a top-level `delivery_cycle_id`. `null` = new chain root (no retained
   * cycle-bearing terminal); a string = the exact durable `fact_id` of the
   * unique preceding validated chain tip (different delivery_cycle_id, may be
   * a retained `legacy_cycle_anchor`); omitted = retained pre-update
   * `legacy_cycle_anchor` / no-cycle legacy history (read-only, never
   * backfilled). Every other fact kind carrying it fails closed (position
   * rule in validate.ts / binding.ts).
   */
  readonly supersedes_project_ready_ref?: string | null;
  /**
   * (S06 post-recovery Authority update) Top-level closed accepted-Plan
   * generation successor edge (contracts §2.2.2 / architecture
   * #/entities/planning-acceptance-succession, STATIC-34 / E2E-27): EXACTLY
   * the cycle-bearing `plan_acceptance` accepted generation carries it at
   * the envelope TOP LEVEL, and only together with a
   * `plan_binding.delivery_cycle_id`. `null` = new chain root (no other
   * cycle-bearing generation for this (stage, delivery cycle) exists in
   * submitted ∪ retained facts); a string = the exact durable `fact_id` of
   * the unique preceding chain tip for the same (stage, cycle); omitted =
   * retained pre-update compatibility root / no-cycle legacy history
   * (read-only, never backfilled). Every other fact kind carrying it fails
   * closed (position rule in validate.ts / binding.ts). The generation
   * identity is decided by the chain structure alone — never by
   * (ref, digest), fingerprint, timestamp, insertion order or newest-wins.
   */
  readonly supersedes_plan_acceptance_ref?: string | null;

  /**
   * (Change A/Change C / .agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness, architecture planning-acceptance-
   * succession Work-attempt currentness, STATIC-36): closed `work`-only append-only
   * successor edge for Work-attempt currentness. EXACTLY a NORMAL `work` fact
   * carries it at the envelope TOP LEVEL. `null` = first attempt of a Work
   * lineage (no other `work` fact for the same lineage exists in submitted ∪
   * retained); a string = the exact durable `fact_id` of the unique preceding
   * chain tip of the same lineage — Execute lineage = Stage + Slice + delivery cycle
   * + accepted generation; Review lineage = Stage-only Review scope + delivery
   * cycle + accepted generation. omitted = retained legacy `work` fact (read-only,
   * never backfilled). Every other fact kind carrying it fails closed. Chain
   * invariant: self-reference, missing/non-work target, cross-stage/slice/cycle/
   * generation target, stale predecessor, branch, cycle, zero/multiple tips → typed
   * fail, no-write. Identity is decided by chain structure alone — never by
   * insertion order, timestamp, Git recency, work_id naming or newest-wins.
   */
  readonly supersedes_work_ref?: string | null;

  /** Closed `recovery_baseline` payload (NORMAL disaster recovery only). */
  readonly recovery_id?: string;
  readonly preimage_status?: MesRecoveryPreimageStatus;
  readonly source_snapshot_sha256?: string;
  readonly source_fact_count?: number;
  readonly forensic_ref?: string;
  readonly audit_ref?: string;
  readonly audit_sha256?: string;
}
