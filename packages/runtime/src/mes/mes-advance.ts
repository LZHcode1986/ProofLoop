/**
 * @proofloop/runtime — the ONE shared typed-code formatter of a two-column
 * outcome. The former Stage-transition shell is RETIRED.
 *
 * What this module is now
 * ----------------------
 *  - the retired transition shell's public operation is GONE: the `mes`
 *    public closed set is `materialize` plus the request-free infrastructure
 *    initialization `init` (`tech-spec/contracts.md#/entities/mes-init-cli-contract`;
 *    init is NOT a transition carrier), so every former transition `kind` is an
 *    unknown-operation typed refusal at the CLI closed-registry gate, before
 *    any request input or state read, with zero Git/MES write
 *    (`.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli`);
 *  - no closed `kind` set, dispatch table, runtime/mes owner set,
 *    request/outcome field set or second runner is registered here any more.
 *    The target public coordination face is the WOL shell's exactly two
 *    operations (`cleanup` / `stage-rotation`, `packages/runtime/src/wol.ts`);
 *  - the single surviving symbol is `mesAdvanceFailureCode`, the canonical
 *    `binding-mismatch` -> `MES.BINDING_MISMATCH` formatter a two-column
 *    report uses for a REJECTED MES column. It owns no state, reads nothing,
 *    writes nothing and decides nothing.
 *
 * Historical note: this module used to host the mechanical entry of one Stage
 * transition. Its coexistence-period acceptance stays in the Git evidence; the
 * retirement is a BEHAVIOUR criterion (unknown-operation typed refusal, and no
 * transitional kind closed set registered anywhere) — source-file existence is
 * not the criterion.
 *
 * What this module deliberately does NOT own
 * ------------------------------------------
 *  - flow-state inference: there is no `kind`, no transition graph, no
 *    Project Stage Map reference and no route / next-action output;
 *  - the per-kind field schema: each former kind's fields belong to that
 *    owner's own closed set (`mes materialize` for the semantic events,
 *    `wol cleanup` / `wol stage-rotation` for the two cross-owner ones);
 *  - durable state: zero store, zero lock, zero fact kind, zero pointer.
 */

/** Canonical typed code of one materialization failure (`binding-mismatch` -> `MES.BINDING_MISMATCH`). */
export function mesAdvanceFailureCode(code: string): string {
  return `MES.${code.toUpperCase().replace(/-/g, '_')}`;
}
