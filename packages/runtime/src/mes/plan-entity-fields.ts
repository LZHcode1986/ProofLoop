/**
 * @proofloop/runtime — Plan proof-entity field declaration (GENERATED — DO NOT EDIT).
 *
 * Regenerate with: node tests/generate-plan-entity-fields.mjs
 *
 * Owner (the ONE machine-consumed source): .agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read
 * `plan_proof_entity_fields:` block. This file is a GENERATED artifact of that block;
 * `tests/s62-plan-entity-single-source.test.mjs` fails when it drifts from the owner
 * (STATIC-55: no second hand-written field list — the implementation derives).
 *
 * `name` is the machine field the accepted-Plan reader emits; `label` is how the
 * accepted Plan renders that field (they differ only where the Plan uses a shorter
 * rendering, e.g. `assertion_class` renders as `class`). `anchor` is the entity
 * Markdown address, not a semantic field.
 */
export type PlanProofEntityKind = 'proof_obligation' | 'seam' | 'coverage' | 'slice_interface';

/** One machine field of one Plan proof entity: emitted key + accepted-Plan label. */
export interface PlanProofEntityField {
  readonly name: string;
  readonly label: string;
}

/**
 * The closed field lists, in the accepted Plan rendering order — generated from
 * the owner declaration; this module is the ONLY implementation copy because it is
 * produced from the owner, not hand-maintained.
 */
export const PLAN_PROOF_ENTITY_FIELDS = {
  proof_obligation: [
    { name: 'po_id', label: 'po_id' },
    { name: 'statement', label: 'statement' },
    { name: 'seam', label: 'seam' },
    { name: 'oracle', label: 'oracle' },
    { name: 'assertion_class', label: 'class' },
    { name: 'owner', label: 'owner' },
    { name: 'anchor', label: 'anchor' },
  ],
  seam: [
    { name: 'seam_id', label: 'seam_id' },
    { name: 'basis_kind', label: 'basis_kind' },
    { name: 'basis_refs', label: 'basis_refs' },
    { name: 'anchor', label: 'anchor' },
  ],
  coverage: [
    { name: 'authority_owner_refs', label: 'authority_owner_refs' },
    { name: 'po_ids', label: 'po_ids' },
    { name: 'kind', label: 'kind' },
  ],
  slice_interface: [
    { name: 'slice', label: 'slice' },
    { name: 'consumes', label: 'consumes' },
    { name: 'produces', label: 'produces' },
  ],
} as const satisfies Readonly<Record<PlanProofEntityKind, readonly PlanProofEntityField[]>>;
