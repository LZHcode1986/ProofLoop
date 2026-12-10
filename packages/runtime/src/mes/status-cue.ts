/**
 * S63-A-T01 — the ONE `status` cue projection (PO-S63-A-01 / PO-S63-A-05).
 *
 * Authority: `tech-spec/contracts.md` §2.3.2 **cue 语义（U10；status 读面）** —
 * `status` 的 cue = 当前可观察状态到 `.agents/contracts/brain/automation/workflow.md` §3.1
 * 中 `owner=status` 行的指针——恰为该行 `WHEN` 键名 + 该行 `READ` 指针，由 §3.1
 * 机械投影；cue 不做路由决定、不建第二张状态映射表。
 *
 * Consequences, all intended:
 *   - the cue keys / READ pointers live ONLY in the generated artifact
 *     (`status-cue-rows.ts`, generated from §3.1 by
 *     `tests/generate-status-cue-rows.mjs`); this module holds NO cue literal,
 *     so no second hand-written cue set can drift from the contract;
 *   - selection is by the observation's OWN state tokens (the projection's
 *     observation value, a typed refusal code, an observed recovery-incident
 *     status, an observed Slice frontier state): a row is projected exactly
 *     when its `WHEN` key equals one of those tokens. There is no
 *     `state -> row` table, so the cue never becomes a routing decision and
 *     never invents a Brain next step;
 *   - `owner=wol/mes/brain` rows are never projected by `status` (their
 *     acceptance面 belongs to their own owner columns).
 */
import type { MesFactEnvelope } from './types';
import { STATUS_CUE_ROWS, type StatusCueRow } from './status-cue-rows';

/** One projected status cue: the §3.1 `WHEN` key and its `READ` pointer, verbatim. */
export interface StatusCue {
  readonly when: string;
  readonly read: string;
}

/** The `owner=status` rows of §3.1, in declaration order (the ONLY cue rows `status` may project). */
export const STATUS_CUE_ROW_KEYS: readonly string[] = STATUS_CUE_ROWS.map((row) => row.when);

/**
 * Project the status cue set of ONE observation: every `owner=status` row whose
 * `WHEN` key is one of the observation's own state tokens, in declaration
 * order. Empty ⇒ the observation realizes no owner=status row (the caller then
 * emits no `cue` key at all — never an empty array).
 */
export function projectStatusCues(tokens: readonly (string | undefined)[]): readonly StatusCue[] {
  const active = new Set<string>();
  for (const token of tokens) {
    if (typeof token === 'string' && token.length > 0) active.add(token);
  }
  if (active.size === 0) return [];
  const rows: StatusCueRow[] = [];
  for (const row of STATUS_CUE_ROWS) {
    if (active.has(row.when)) rows.push(row);
  }
  return rows.map((row) => ({ when: row.when, read: row.read }));
}

/**
 * The UNRESOLVED recovery-incident identities of one durable set — the C3 cue
 * condition of the §3.1 `owner=status` `MES_RECOVERY_REQUIRED` row
 * (`.agents/contracts/brain/automation/workflow.md` §3.1 C3 line;
 * `tech-spec/acceptance.md#/entities/E2E-76` cue-signal supplement + the
 * STATIC-54 supplement).
 *
 * The condition is a DURABLE FACT RELATION, decided as a SET DIFFERENCE over
 * the facts themselves — never over archive text:
 *
 *   declared  — the incident identities the durable facts name (the closed
 *               incident-bearing `forensic_ref` binding);
 *   completed — the incident identities a durable `recovery_baseline` epoch
 *               completed the re-baseline for (its `forensic_ref` binding and
 *               its `recovery_id` epoch identity);
 *   token     — `declared \ completed`: an incident is "recovery required" only
 *               while it is declared and NOT yet re-baselined.
 *
 * The incident ARCHIVE is deliberately NOT an input: its `status` string is a
 * capture-time historical marker, never a report about the CURRENT blocker, and
 * the STATIC-54 supplement declares the "read the forensic artifact's `status`
 * field to produce a cue" implementation form a RED leg. This projection
 * therefore reads no file at all — it is a pure function of the durable facts.
 *
 * DESIGN FACT (current model): the closed MES schema carries exactly ONE
 * incident-bearing durable field (`recovery_baseline.forensic_ref`) and every
 * fact carrying it also completes the epoch it names, so `declared ⊆ completed`
 * holds BY SCHEMA CLOSURE: the difference is EMPTY and this cue is UNREACHABLE
 * today — a design fact, not a missing wire (see the §3.1 note and the
 * `tech-spec/acceptance.md#/entities/STATIC-54` supplement). The row stays as
 * the §3.1 `owner=status` signpost and fires as soon as a durable relation
 * declaring an OPEN incident exists, with no change here and zero new fact kind
 * / durable field.
 */
export function unresolvedRecoveryIncidentRefs(
  facts: readonly MesFactEnvelope[],
): readonly string[] {
  const declared = new Set<string>();
  for (const fact of facts) {
    const incidentRef = fact.forensic_ref;
    if (typeof incidentRef === 'string' && incidentRef.length > 0) declared.add(incidentRef);
  }
  if (declared.size === 0) return [];
  const completed = new Set<string>();
  for (const fact of facts) {
    if (fact.fact_kind !== 'recovery_baseline') continue;
    const incidentRef = fact.forensic_ref;
    if (typeof incidentRef === 'string' && incidentRef.length > 0) completed.add(incidentRef);
    const recoveryId = fact.recovery_id;
    if (typeof recoveryId === 'string' && recoveryId.length > 0) completed.add(recoveryId);
  }
  return [...declared].filter((incident) => !completed.has(incident)).sort();
}

/**
 * The ONE §3.1 `owner=status` key the unresolved-recovery observation projects.
 * The row (its `WHEN` key + `READ` pointer) still lives ONLY in the generated
 * artifact (`status-cue-rows.ts`); this constant is the signpost SELECTOR, not a
 * second cue set, and a single key literal is not an enumeration (STATIC-54 S3).
 */
const MES_RECOVERY_REQUIRED_CUE = 'MES_RECOVERY_REQUIRED';

/**
 * The `MES_RECOVERY_REQUIRED` cue tokens of one durable set: the §3.1 row is
 * projected exactly when `unresolvedRecoveryIncidentRefs` finds an incident that
 * is declared but not yet re-baselined. No unresolved incident ⇒ no token ⇒ the
 * caller emits no `cue` key (never an empty array, never a fabricated signpost).
 */
export function unresolvedRecoveryIncidentCueTokens(
  facts: readonly MesFactEnvelope[],
): readonly string[] {
  return unresolvedRecoveryIncidentRefs(facts).length === 0 ? [] : [MES_RECOVERY_REQUIRED_CUE];
}

/**
 * The OBSERVED Slice-frontier state tokens of one observation's Execute L2
 * projection: the `state` the projection already derived for each Slice of the
 * observed Stage + cycle, handed on as observation tokens.
 *
 * This is a read-side OBSERVATION, never a second judgement: the state is the
 * Execute projection's own closed value (`MES_SLICE_EXECUTE_STATES`), and the
 * only thing done here is an EQUALITY read against the §3.1 `owner=status`
 * keys — there is no `state -> row` table, no translation and no invented
 * frontier. A missing / non-string / empty state yields NO token (no cue is
 * fabricated); the result is deduped and sorted, so the token set never depends
 * on Slice order. A cue is a state SIGNPOST: while the frontier stays in that
 * state every `status` projects the row, while whether the execution work is
 * really in flight is Brain's judgement from Link / lifecycle facts.
 */
export function sliceFrontierStateTokens(
  slices: readonly { readonly state?: unknown }[] | undefined,
): readonly string[] {
  const tokens = new Set<string>();
  for (const slice of slices ?? []) {
    const state = slice?.state;
    if (typeof state === 'string' && state.length > 0) tokens.add(state);
  }
  return [...tokens].sort();
}

/**
 * Render ONE cue as the human-readable pointer line. The text is the row's own
 * `WHEN` key + `READ` pointer verbatim (never a translated verdict or a
 * human-readable paraphrase).
 */
export function formatStatusCue(cue: StatusCue): string {
  return `cue=${cue.when} -> ${cue.read}`;
}

/**
 * Append the mechanically projected §3.1 pointer to a typed refusal message:
 * PO-S63-A-02 requires the fail-closed observation to carry **原因 + 该读哪一节**
 * (config `tech-spec/contracts.md` §2.3.2 cue semantics / E2E-76 ②). The suffix
 * is projected from the generated row, never written by hand.
 */
export function withStatusCuePointer(message: string, code: string): string {
  const [cue] = projectStatusCues([code]);
  if (cue === undefined) return message;
  return `${message} — read: ${cue.read}（workflow.md §3.1 \`${cue.when}\`）`;
}
