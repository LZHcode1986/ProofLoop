# Git Boundary CLI Contract

本 Contract 定义 Brain 向 Runtime `proofloop boundary close` CLI 发送的机械 Git 边界请求，以及调用前后 Brain 必须重读的 Git 事实。它只描述机械 root/path/index/dirty/allowed scope/commit/worktree 语义；不引入 Gate、Review、Manifest、Receipt 或 admission 业务前置。

Brain owns the judgment that a boundary is ready and owns recovery decisions.
Runtime owns the deterministic Git transaction. Brain and every Agent MUST NOT
establish a write Git boundary by running `git add`, `git mv`, or `git commit`
directly. There are exactly TWO explicit exceptions, both pre-staged-rename
shaped: the CLI never runs `git mv` itself, it only validates an already-staged
exact pure rename set and commits it.

- `artifact-archive` (LEGACY single same-Stage form): Brain pre-executes the
  exact `git mv` of one tracked source to one absent destination inside the same
  `delivery/stages/<stage-id>/` directory; the CLI validates the already-staged
  rename (source tracked at pre-commit HEAD, destination absent, blob/mode
  preserved) and commits it.
- `map-archive`: Brain pre-executes the exact `git mv` of
  `delivery/project-stage-map.md` to
  `delivery/archive/project-stage-map-<NN>.md` (`<NN>` two-digit zero-padded,
  starting at `01` and incremented by exactly one per rotation); the CLI
  validates the already-staged rename (source tracked at pre-commit HEAD,
  destination absent at HEAD and never present in Git history, the destination
  number is the NEXT one after the existing archives, blob/mode preserved, exact
  canonical source path, closed two-digit `<NN>` shape) and commits it with the
  stable message `map-archive: <NN>`.

No other Agent may run any write Git command (the user-authorized `breakthrough` exploration worktree exception is stated below). Every other boundary type keeps the
Runtime as the sole owner of all Git writes.
Candidate-basis verification fixtures (SPV `EXISTING_SEAM` actual seam rerun) are NOT project Git write boundaries: fixture-local Git state lives only in the independent disposable verification fixture/sandbox and never touches the canonical/common repository or its shared common Git metadata. Inside the disposable fixture the current public seam may be exercised — fixture-local `boundary close`/worktree/commit/ref calls are simulated fixture-local operations under the isolation policy and establish no candidate or operational boundary for the actual reviewed project; the write-boundary prohibition applies to the canonical/project repository only. The single Runtime owner of project Git write boundaries and the two pre-staged-rename exceptions (`artifact-archive` legacy form, `map-archive`) remain unchanged. The verification-fixture boundary rule (isolation preconditions, allowed fixture activity, typed-blocker semantics, observation-only status) is single-authority at `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion`; this Contract only references it and does not duplicate it.
- NORMAL Brain/Agent 不得自行运行 `git worktree add/remove/prune`，也不得自行拼接 `.pi/git/worktrees/...` 等 worktree path；NORMAL worktree lifecycle mutation 只经 public mechanical worktree seam（`proofloop worktree create|list|remove`）执行；Worker/CV/Prototype 不拥有 worktree lifecycle mutation。例外：用户明确授权的 `breakthrough` 独立探索 worktree（`.proofloop/prototypes/<id>`、分支 `proto/<id>`）不属于 NORMAL lane 或任何 boundary type；Brain 可在该授权范围内手工运行 `git worktree add/remove` 创建、清理该探索 worktree 与分支，此例外不改变正式 lane 的机械所有权。

For `artifact-archive`, Brain also owns WHAT is archived and WHY:
the CLI never interprets the archive's business rationale or credential — it
validates ONLY mechanical Git facts (source/destination/stage/path/HEAD/
index/blob-mode).

For `map-archive`, Brain likewise owns the rotation judgment (when to rotate,
i.e. the `<NN>` rotation number), while the Map CONTENT writer stays Planner
only. The CLI validates mechanical Git facts only (canonical source path,
destination shape and single-use, next-number sequencing, HEAD/index/blob-mode);
it never decides which generation was superseded, never writes Map bytes, and no
other mechanism (MES transition, `PROJECT_READY`, Stage archive batch) creates
this boundary.

## Use when

Use this contract whenever an authorized change must become a Git commit.
This Contract owns the public `boundary close` mechanical seam; it does not
define the global public CLI surface (owner: `.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli` /
§1.2 — current active domains `boundary`, `integration`, `worktree`). Other
active mechanical domains (`integration`, `worktree`) are owned by their
respective Contracts and are not redefined here. Boundary types:

- `baseline-authority` — seed authority documents;
- `stage-plan` — close a candidate Plan (+ canonical Project Stage Map) boundary before fresh SPV;
- `artifact-archive` — commit a pre-staged exact pure rename (purely mechanical; no business rationale). TWO closed forms: the legacy single same-Stage rename (Brain pre-executes the exact `git mv`) and the full-Stage cross-directory archive transaction (Runtime-internal `git mv` batch inside `packages/runtime/src/stage-archive.ts`, ONE controlled commit; Brain still owns the archive judgment/timing; the destination root is derived from the Stage id (`delivery/archive/<stage>/`) and no cycle-key is supplied);
- `map-archive` — archive the current canonical Project Stage Map generation: Brain pre-executes the exact pure rename `delivery/project-stage-map.md` → `delivery/archive/project-stage-map-<NN>.md` (`<NN>` two-digit zero-padded, single-use, next rotation number); the CLI validates the already-staged rename and commits it as `map-archive: <NN>`. Purely mechanical: this type never writes Map bytes (Map content writer stays Planner only) and carries no Stage/Slice;
- `authority-update` — commit an approved authority update;
- `workflow-contract-update` — commit explicitly listed Skill/Contract/agent-config alignment;
  **Alignment 的判定边界**：`workflow-contract-update` 承载的是把 Skill/Contract 文本对齐到**已生效的 canonical Authority / accepted Plan 裁定**的机械落盘（含删除与现行 Authority/Plan 冲突的过紧测试判据——该判据本身不是 Authority，其修正依据是既有裁定，不产生新义务）。凡新增、放宽或改变长期义务/权限/验收语义的文本变更**不属于** alignment，必须走对应 owner 的 Authority route（`authority-update` / Propose）；Brain 不得以 alignment 名义自改框架语义。区分判据：改动后每条义务都能在**改动前已存在的** Authority/Plan 文本中找到依据 ⇒ alignment；找不到 ⇒ Authority 变更。
- `prototype-checkpoint` — commit an isolated Prototype checkpoint;
- `stage-close` — close an accepted Stage boundary (mechanical only);
- `direct-fix` — commit a bounded General fix;
- `runtime-repair` — commit an explicitly authorized Runtime/Host repair;
- `slice-output` — post-final-CV-PASS candidate freeze：把最终 CV `PASS` 且仍 current 的 Slice worktree 内容机械固定为 candidate commit，并建立/确认 durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>`，身份规则见 `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`；mechanical Git commit; no admission consumer）。
- `frontend-merge` — 受控前端并入/确认（semantic owner：`tech-spec/contracts.md#/entities/frontend-delivery-boundary`）。只跑在规范主仓、规范主分支；主仓写入序列化复用既有 per-canonical-root 事务锁（`mes/transaction.ts#acquireTransactionLock`；前置条件段说明），本类型不新建锁。TWO closed forms（`frontend-merge.ts#FRONTEND_MERGE_FORM_FIELDS` 是唯一字段声明，`shape query` 逐项渲染同一常量）：
  - `batch`：把一个独立评审批次并入主分支，产生 ONE merge commit（双亲 = 旧主仓 HEAD 与批次 HEAD）并在 `delivery/frontend/<cycle>/batch-<batch-id>.json` 落一条可重读记录。**批次由固定提交 SHA `batch_head` 钉住**（调用方不得只给分支名：路径相同 ≠ 内容没变；活动分支 `fe/<batch-id>` 若存在必须仍指向该 SHA，否则 named zero-write）；调用方**不得**声明文件集：业务路径由固定两端现算（`diff_base = merge-base(main, batch_head)`，`git diff --name-only diff_base batch_head`）。**准入由既有 Git 合并前置决定**，`review_ref` 仅展示、不授权，记录不得声称 PASS 或 Reviewer 实例归属。**受保护面沿用既有 owner**（`vnext/protected-paths.ts#CANONICAL_PROTECTED_ROOTS`）：批次触及任一受保护根即 `BOUNDARY.SCOPE_VIOLATION` 零写；`delivery/frontend/**` 仍由本边界独占。合并判据 = 既有 Git 合并规范：提交前 `git merge-tree --write-tree --merge-base` 三方预检，暂存业务树必须等于该预检树；提交后只核双亲、记录字节、扣除记录后的业务差分 = 声明文件集。真实冲突保留既有 Git/Integration 冲突诊断。记录正文不自引用其 commit 哈希。**重放先读记录**：按 `delivery_cycle_id` + `batch_id` 读回既有记录与其引入提交，比对请求的固定 `batch_head`，并用记录自身的 `pre_commit_head` / `diff_base` / `files` 与 Git 真值复算、复核该引入提交的双亲（**篡改记录 ⇒ 拒绝**），主线推进不使旧请求失效。分支 HEAD 与固定 SHA 不符按**内容漂移诊断**（`BOUNDARY.FRONTEND_REPLAY_CONFLICT`，与同址异内容同族）拒绝。
  - `adoption`：登记用户明确的 `frontend finish`。按 handoff 摘要寻址 `delivery/frontend/<cycle>/adoption-<blob-sha256>.json`，只写这一条确认记录，不改业务树、不补造批次或评审。确认原件只取 Host 会话里 `role: user` 的 exact entry（`confirmation_entry_id` 定位、正文摘要入记录）；Brain 自述、转述成用户的 Agent 消息、Link 投递、不可读原件一律不产生有效确认。目标 commit 必须可读且在主分支历史上。
  - 两形态都要求 `expected_head` / `expected_branch`；`paths` / `stage` / `slice` / `description` / `tolerated_paths` / `other_slice_declared_files` / `attempt_scope` 禁填；混合形态、缺项、未知项具名拒绝。相同输入精确重放返回已写记录，同址异内容拒绝。`delivery/frontend/**` 只由本类型写：其它 boundary 类型、Work Packet allowed scope 与 Integration 都不得覆盖该面。


Integration 不是本 Contract 的边界类型：把一个 CV `PASS` 且 durable canonical candidate ref current 的 Slice candidate 集成进当前 Stage 工作树是独立的专用机械事务，定义在 `.agents/contracts/brain/automation/integration.md`（公共入口 `proofloop integration apply`）。`boundary close` 的全部既有边界类型（含 `slice-output`）语义保持不变；本 Contract 不新增 Integration boundary type，也不把 Integration 折叠进 `close` 操作。

## Canonical Stage Map path and archive root are type-guarded

`delivery/project-stage-map.md` and the Map archive face
`delivery/archive/project-stage-map-<NN>.md` are single-writer surfaces; the
boundary-type registry itself enforces it and fails closed with
`BOUNDARY.SCOPE_VIOLATION` before any Git write (mirrors the read-only
`delivery/archive` root guard `PO-S32-D-03`):

- the canonical Map path is requested ONLY by `stage-plan` (the Planner content
  face, in the same atomic candidate boundary as the candidate Plan) and by
  `map-archive` (as the pure-rename source). Every other type — including
  `direct-fix`, `authority-update`, `workflow-contract-update`, `stage-close`,
  `runtime-repair` and `slice-output` — is refused, which mechanically closes the
  second-writer face;
- `delivery/archive/project-stage-map-<NN>.md` is READ-ONLY for every type
  except `map-archive` (the numbered pure-rename destination): ordinary
  boundaries, `stage-plan`, `artifact-archive`, the Evidence purpose writer,
  integration and Work Packet allowed scopes may neither create nor modify nor
  overwrite it, and `map-archive` may only create a NEW destination (single-use;
  a destination that ever existed in Git history refuses);
- the legacy generation-directory root `delivery/stage-map-archive/**`
  (ADR-044 shape) is READ-ONLY for **every** type, `map-archive` included: it is
  a historical snapshot outside the current generation set, never a writer face.

## Boundary request

The request is a closed object sent to the public Runtime CLI:

```json
{
  "domain": "boundary",
  "operation": "close",
  "boundary_type": "<Boundary Type>",
  "expected_head": "<40-char sha>",
  "expected_branch": "<branch>",
  "expected_worktree": "<root-relative worktree identity | '.' (ordinary-boundary default)>",
  "stage": "S<digits>",
  "slice": "<slice-id>",
  "paths": ["<explicit root-relative paths>"],
  "attempt_scope": "<slice-output only, OPTIONAL: the canonical 64-hex Work identity tag of THIS attempt; the identity is derived when omitted>",
  "other_slice_declared_files": ["<slice-output only: other-Slice declared dirty paths>"],
  "tolerated_paths": ["<ordinary-boundary exact dirty files to leave uncommitted>"],
  "description": "<single-line description>"
}
```

Only fields applicable to the selected boundary type are sent. The CLI rejects
unknown fields, path escapes, protected `.git/**`/`.proofloop/**` paths, and an
unexpected HEAD/branch. Ordinary boundaries also require an initially empty
index; `artifact-archive` (legacy form) and `map-archive` are the two exceptions,
each allowing only an already-staged exact pure rename set — exactly one rename
for those two single-source forms, or the closed Stage inventory set for the
full-Stage `artifact-archive` form — validated before commit.

The digest/path fields are type-scoped and closed:

- `attempt_scope` — `slice-output` ONLY, and **OPTIONAL there (derive-or-reconcile)**:
  the canonical 64-hex Work identity tag of THIS attempt
  (`mes:work:<stage>:<slice>:<tag>`). The durable identity is DERIVED by the
  Runtime from the current lane Work fact, so the caller never has to supply it
  and never has to assemble it: the durable candidate ref is
  `proofloop-<stage>-<slice>-<attempt_scope>` either way; a legacy/plain Work
  identity has no tag and its already-durable plain ref stays untouched.
  A relayed value is corroboration ONLY (an opaque source identity like
  `actionToken` — never a caller-assembled ref name) and is RECONCILED before
  any Git write against the derived identity (see "Runtime-derived slice-output
  identity and scope" below): a relayed value that disagrees with the current
  lane Work, or a relayed tag on a legacy/plain lane Work, is a
  `BOUNDARY.REQUEST_INVALID` no-write; a relayed non-64-hex value, or the field
  sent with any other boundary type, is likewise `BOUNDARY.REQUEST_INVALID`.
  No error code is added by that reconciliation.
- `archive_cycle_key` — **not part of the current request surface.** A full-Stage archive
  destination root is `delivery/archive/<stage>/` (no cycle-key segment), and the request
  carries no archive-key field. Archives that already live under a `<cycle-key>/<stage>/`
  layout stay in place byte-identical and are never rewritten or migrated. When the
  full-Stage form applies, the staged
  rename set must cover EXACTLY the complete tracked inventory of
  `delivery/stages/<stage>/` (same relative suffix per destination, source
  inventory drift refuses), and that inventory must lie inside the archive
  closed set — `plan.md` plus `evidence/**` of that Stage. Any other tracked
  path makes the whole archive typed-refuse (never silently archived, never
  silently dropped): widening the archive set is an Authority change, not a
  caller choice. Every destination must be absent at the pre-commit
  HEAD and never have existed in Git history, and every source blob/mode must
  be preserved. Absent = the legacy single same-Stage rename form. Sent with
  any other boundary type, or a non-canonical value → `BOUNDARY.REQUEST_INVALID`.
- `paths` for `map-archive` — EXACTLY two `paths`, in this order:
  `delivery/project-stage-map.md` (rename source) and
  `delivery/archive/project-stage-map-<NN>.md` (rename destination). Any other
  count, a non-canonical source, a destination outside that closed shape, or an
  illegal `<NN>` (not two-digit zero-padded, or `00`) →
  `BOUNDARY.REQUEST_INVALID`; a `<NN>` that is not the NEXT rotation number
  after the existing archives (decrement / skipped number / collision) →
  `BOUNDARY.RENAME_INVALID`. Both `expected_head` and `expected_branch` are
  REQUIRED; `map-archive` carries no `stage`, `slice`, `attempt_scope`,
  archive-key field, tolerance list or other-Slice list. The `<NN>` travels only
  inside the destination path and in the commit message.
- `other_slice_declared_files` — `slice-output` ONLY. The other-Slice
  declared dirty paths (tolerance scope only): they may remain dirty in an
  interleaved worktree but are NEVER selected, staged or committed by this
  boundary (see the Slice isolation rules below). Rejected for every other
  boundary type.
- `tolerated_paths` — ordinary-boundary exact-file tolerance. Each path is
  root-relative, duplicate-free, non-protected, and must be dirty when the
  transaction starts. It is admitted to the strict dirty scope but is never
  selected, staged, or committed; the result reports the same sorted paths.
  It is rejected for `slice-output`, which uses `other_slice_declared_files`.
- The retired `manifest_digest` / `cv_receipt_digest` request fields are
  GONE from the closed schema; the retired artifact-archive digest request
  field is GONE as well. Sending any of them is rejected as unknown fields
  (`RUNTIME.INPUT_INVALID`). They are not replaced.
- `frontend_form` / `delivery_cycle_id` / `handoff_commit` / `handoff_blob_sha256` / `batch_id` / `review_ref` / `finish_commit` / `confirmation_entry_id` — `frontend-merge` ONLY（two-form face above；`frontend_form` 是形态判别字段）；任何其它 boundary type 携带即 `BOUNDARY.REQUEST_INVALID`。
- `expected_worktree` — canonical root-relative Git worktree identity；本 boundary 的 mechanical transaction root。普通 boundary 缺省 `.`（canonical Project Root）；`slice-output` / `prototype-checkpoint` 是 worktree-targeted boundary，REQUIRE 显式非空值。CLI 以 canonical Project Root 为锚解析并验证：root-relative / no escape；realpath readable directory；exact Git toplevel（`git rev-parse --show-toplevel` resolved-path equality）；同一 Git common repository。非 `.` `expected_worktree` 用于其它 boundary type → `BOUNDARY.REQUEST_INVALID` fail closed（Git write 前）。该值从不从 cwd 或目录名推断。

For `slice-output`, Brain MUST send `stage`, `slice` and `expected_head` (the
current HEAD is pinned so a mismatch fails before any Git write).
The boundary establishes or confirms the durable attempt-scoped candidate ref
(`proofloop-<stage>-<slice>-<attempt-scope>`; scope derivation owned by
`brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`) in one
freeze of the final CV-passed worktree content: ref absent → create; ref
already points to the same commit → idempotent; ref already points to a
DIFFERENT commit → refuse overwrite (fail closed, typed recovery blocker —
a new attempt establishes a new identity, never force-update, delete-and-
recreate, or port via `direct-fix`).

Slice isolation semantics (P0 interleaved worktree):

- `paths` is the current Slice COMMITTABLE scope — exactly the Work Packet
  allowed scope when the caller declares one. For a durably identifiable lane
  it is OPTIONAL: omitted ⇒ the Runtime derives the committable face from the
  actual dirty set ∩ the accepted Plan's Slice module scope (see
  "Runtime-derived slice-output identity and scope"); supplied ⇒ used verbatim
  but still bounded by that module scope;
- `other_slice_declared_files` is the TOLERANCE scope — other Slices'
  declared dirty paths that may remain in the worktree but are NEVER
  selected, staged or committed by this boundary;
- every `paths` / `other_slice_declared_files` entry is canonical,
  root-bound and never protected; each list is duplicate-free; the two lists
  must be mutually NON-OVERLAPPING — a prefix overlap fails closed with
  `BOUNDARY.SLICE_POLICY_INVALID` before any Git write;
- the strict dirty gate tolerates `paths` ∪ `other_slice_declared_files` (plus,
  for a durably identifiable lane, the Runtime-derived Slice module scope — the
  TOLERANCE side only; the commit set is never widened) and commits exactly
  `paths`; remaining other-Slice dirt is reported through `dirty_after` and
  every tolerated one-level path through `plan_scope_crossings`.

### Runtime-derived slice-output identity and scope

For `slice-output` the Runtime derives the durable identity, the committable
declaration face and the module scope from facts it already owns; the Brain only
identifies the lane. All refusals below happen BEFORE any Git write (typed
no-write; only read-only Git probes such as `rev-parse` may run), and no error
code is added — they reuse `BOUNDARY.REQUEST_INVALID` (identity),
`BOUNDARY.SCOPE_VIOLATION` (scope), `BOUNDARY.SLICE_POLICY_REQUIRED` and
`BOUNDARY.NO_CHANGES`.

- **Attempt identity** — derived from the current durable lane Work fact of
  `(stage, slice)` (`mes:work:<stage>:<slice>:<tag>`, the SAME derivation
  `execute.git_candidate` uses). An OMITTED `attempt_scope` yields exactly the
  derived tag (the normal shape); a RELAYED one must equal it. A relayed tag
  on a legacy/plain lane Work (no 64-hex tag), an
  ambiguous lane Work set, an unreadable MES relation, or a lane Work whose
  Git basis targets another worktree is a typed no-write. One fact, one口径:
  the boundary never establishes a candidate ref the canonical candidate
  identity could not name.
- **Slice module scope** — derived from the accepted Plan's per-Task
  `execution_scope` of THIS Slice (union of `code_paths` + `test_paths`), read
  from the exact digest-verified Plan blob at the lane Work's Git basis.
- **Committing face** — the commit manifest is the ACTUAL dirty set ∩ the
  committable declaration face. `paths` is OPTIONAL for a durably identifiable
  lane: when omitted, the Runtime derives the face from the actual dirty set
  intersecting the Slice module scope (the caller supplies no business list);
  when supplied it is used verbatim (legacy / explicit narrowing) but stays
  bounded by the Slice module scope. Either way the two-level disposition is
  mechanical:
  - level 1 (inside the Slice module scope, outside the committable face) is
    NOT committed and is recorded STRUCTURALLY: `plan_scope_crossings` names
    each tolerated path with the owning Task(s) of this Slice and the module
    roots that tolerate it (`dirty_after` stays `true` as well);
  - level 2 (outside the Slice module scope, undeclared) is a typed refusal
    with no commit and no ref. A declared `paths` entry outside the Slice
    module scope is likewise a typed refusal. This refusal is never relaxed.
- **One face, one rule set** — the order is fixed: pre-Git validation of what
  the caller supplied (a DECLARED face is fully knowable, so it is validated in
  full — shape + tolerated overlap — and a malformed declared policy still fails
  closed before any Git access; with an omitted `paths` only the tolerated
  list's shape can be checked there), then the
  committable face is resolved EXACTLY ONCE (declared `paths`, else the derived
  face), then the ONE authoritative check over (final face + tolerated list)
  runs before any staging — the same rules whichever way the face was resolved,
  with no route that bypasses it (no `return`-based branch, no placeholder
  call). That authoritative check enforces: every face entry root-bound / never
  protected / duplicate-free, `other_slice_declared_files` root-bound,
  duplicate-free, and NON-OVERLAPPING with the face
  (`BOUNDARY.SLICE_POLICY_INVALID`). Omitting `paths` never skips it. A derived
  face that overlaps the tolerated list is a typed NO-WRITE — the Runtime never
  silently subtracts the tolerated path and commits the rest (that would
  falsify the record). `other_slice_declared_files` is tolerance only: it is
  recorded (`plan_scope_crossings` / `dirty_after`) and NEVER enters the commit
  set.
- **Project Root ownership (no silent degradation)** — the derivation reads the
  durable relation from the CANONICAL (main) Project Root of the same Git common
  repository as the targeted lane. Two observations decide it, and BOTH are
  tri-state — "unknown" is never merged into a determinate branch:
  - Git worktree identity of `--project-root`: observed MAIN ⇒ proceed;
    observed LINKED worktree ⇒ typed `BOUNDARY.REQUEST_INVALID` (a lane never
    owns the durable relation); observation FAILED / unresolvable ⇒ typed
    `BOUNDARY.REQUEST_INVALID` naming that the Project Root identity cannot be
    confirmed — an unverifiable owner is never read as the main root;
  - Git common-repository relationship of `--project-root` and
    `expected_worktree`: observed SAME ⇒ proceed; observed DIFFERENT ⇒ typed
    refusal; observation FAILED ⇒ typed refusal with its own reason (never
    reported as a proven mismatch).
  The MES snapshot follows the same rule: ABSENT in the canonical root (never
  seeded: historical Slices, pure-Git fixtures) ⇒ "no durable relation" and the
  legacy shape; PRESENT but unreadable / corrupt / symlinked ⇒ typed no-write;
  absence that cannot be CONFIRMED ⇒ typed no-write. Silent degradation to the
  legacy `paths`-required shape is forbidden: it would disguise a lost
  derivation as old behavior.
- **Empty derived face** — an omitted `paths` whose derived face is empty is
  `BOUNDARY.NO_CHANGES`, never a silent empty commit.
- **Compatibility (explicit, two points)**:
  1. for a lane whose Plan scope is NOT durably derivable — no durable lane
     Work for `(stage, slice)` (historical Slices, pure-Git fixtures), an
     accepted Plan binding without `plan_digest`, or a Plan whose Tasks of this
     Slice declare no `execution_scope` (old generation Plan) — the output is
     byte-identical to the pre-derivation behavior: `paths` stays REQUIRED
     (`BOUNDARY.SLICE_POLICY_REQUIRED` when omitted) and no Plan byte, digest,
     history or archive is read-judged, rewritten or re-computed;
  2. for the SAME Work identity, a WRONG `attempt_scope` moves from "accepted
     and committed" to a typed `BOUNDARY.REQUEST_INVALID` no-write. This is
     INTENDED by this Contract (a candidate ref the canonical identity could never name) and is NOT a regression.
  Every OTHER boundary type keeps its original behavior verbatim; their result
  object carries no `plan_scope_crossings` field.

There is no Manifest, Evidence, Receipt, CV digest or admission prerequisite.

## Preconditions

Brain must re-read and establish, before invoking the CLI:

- canonical Trust Root and expected branch;
- current HEAD and an empty index (except the pre-staged-rename types: `artifact-archive`, where the exact rename set is already staged — by Brain in the legacy form, or by the controlled Runtime archive transaction in the full-Stage form — and `map-archive`, where Brain has already staged the exact Map rename);
- the selected boundary's exact mechanical scope and no unresolved scope decision;
- for `slice-output`: `expected_head`, `stage`, `slice`, the Work Packet
  committable `paths` (omitted for a durably identifiable lane — the Runtime
  derives it) and (when other Slices have declared dirty output)
  `other_slice_declared_files`。`attempt_scope` is **NOT** a callable
  precondition: the attempt identity is DERIVED from the current lane Work, so
  omitting it is the normal shape and relaying it is only corroboration — the
  field rule above is the sole owner of that口径。该 boundary 的调用前置（post-final-CV-PASS freeze、Brain 已 fresh-read current worktree diff）由 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）上游保证，本 Contract 只做机械校验，不复制 Execute 流程。
- `slice-output` 在 `MES_MAINTENANCE` 上游只固化 isolated maintenance Git evidence；candidate commit/ref 不产生 MES Git fact、不进入 normal `READY_TO_INTEGRATE`/`INTEGRATED` 状态，后续 mode-specific Integration/maintenance Review 仍须由 Brain 以 recovery binding 复核。
- for `artifact-archive` (LEGACY form): exactly one tracked source and one
  absent destination inside the same Stage directory, with the exact
  `git mv` already staged by Brain; FULL-STAGE form:
  the staged rename set covers exactly the tracked Stage inventory renamed
  into `delivery/archive/<stage>/` (full-Stage form above).
- for `map-archive`: the canonical source `delivery/project-stage-map.md` is
  tracked at the pre-commit HEAD; the destination
  `delivery/archive/project-stage-map-<NN>.md` is absent at the pre-commit HEAD
  and has never existed in Git history; `<NN>` is the NEXT two-digit rotation
  number after the existing archives; the exact `git mv` is already staged by
  Brain with the source blob/mode preserved byte-for-byte and the worktree clean
  (no other index entry).
- worktree-targeted boundary（`slice-output` / `prototype-checkpoint`）：Brain MUST send explicit root-relative `expected_worktree`；`slice-output` 的 `expected_worktree` 必须精确等于 canonical Runtime-owned lane identity `.proofloop/worktrees/<stage>-<slice>`（lane identity binding，以 request `stage`/`slice` 计算，Authority 见 `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`）；`prototype-checkpoint` 的 `expected_worktree` 必须是 Prototype lane（`.proofloop/worktrees/` 下、basename 以 `prototype-` 开头）。CLI 以 canonical Project Root 为锚验证 `expected_worktree` 是同一 Git common repository 内的 exact Git toplevel，并以该 toplevel 作为 transaction root 执行 `closeGitBoundary`。Same-repository predicate：`realpath(expected_worktree) == git rev-parse --show-toplevel(expected_worktree)`，且 `git common repository identity(expected_worktree) == git common repository identity(Project Root)`。具体 helper/命令实现由 Runtime owner 决定，不把源码算法复制进 Contract。
- `artifact-archive` full-Stage cross-directory form: the controlled
  Runtime archive transaction (`packages/runtime/src/stage-archive.ts`) owns
  the internal `git mv` batch, staging and ONE `artifact-archive` commit into
  `delivery/archive/<stage>/`; Brain owns the archive
  judgment (which Stage, when, why). The
  `delivery/archive` root is READ-ONLY for every other writer: ordinary
  boundary types, integration, the ordinary Evidence purpose writer and Work
  Packet allowed scopes all refuse it fail-closed (`PO-S32-D-03`); only this
  transaction may create NEW destinations there and never overwrite.

### Boundary-specific mechanical preconditions

- `stage-plan`: candidate Plan 与 Planner 产出/更新的 Project Stage Map（确切路径为 `delivery/project-stage-map.md`）位于同一原子 tracked Git boundary，以保证 candidate Plan 与引用的 Map entry 共享同一 candidate Git basis；SPV `PLAN_READY`
  不属于本次提交前置条件，必须在 boundary 完成后对新 HEAD fresh 执行。
  该 boundary 是记录 candidate Plan 及对应 Project Stage Map 的机械 Git 提交：推进 HEAD 记录相同 candidate
  blob（包含 candidate Plan 与 candidate Map entry）且语义 Planning 输入基础未变时不单独使 Planner continuation 失效（Planner
  currentness 见 `.agents/contracts/brain/automation/agent-lifecycle.md` §5.2）；Stage/
  Authority/candidate/code-reality/branch/trust-root/scope 真实变化仍使 binding
  失效。其机械范围严格限定于当前 Stage 目录 `delivery/stages/<stage-id>/` 及确切规范 Map 路径 `delivery/project-stage-map.md`；Map 唯一 writer 仍唯有 Planner，Brain 保持纯机械边界归属，不引入新 phase、fact、Gate 或 Receipt。SPV 的 exact candidate Plan/Git tuple 严格性与 Plan revision 后 fresh
  full initial 要求不受影响（见 lifecycle §5.2）。
  When unrelated dirty Stage artifacts must be preserved, Brain may list their exact
  root-relative files in `tolerated_paths`; those files pass the strict gate but
  are excluded from the candidate commit and remain visible in `dirty_after`.
- `stage-close`: 机械 Git 关闭；无 Gate/Review/Receipt/Manifest 业务前置。
- `artifact-archive`: Brain 决定归档的 artifact、时机与理由（Brain owns
  the archive judgment），并预执行精确 `git mv`；CLI 不判断归档理由或
  credential。CLI 只做纯机械的 pre-staged exact rename 校验：source
  tracked 且 pre-commit HEAD 未改变、destination 缺失、blob/mode 保留、
  路径 root-bound 且在同一 Stage 目录。
- `authority-update` / `workflow-contract-update`: Brain 已取得相应批准，并提供
- `map-archive`: Brain 决定何时归档与哪个 `<NN>`（下一个两位递增编号），
  并预执行精确 `git mv`；CLI 不自跑 `git mv`、不写 Map 字节、不判断某个世代是否
  被替代。该类型只归档**当前** canonical generation 的一份完整 Map（destination
  `delivery/archive/project-stage-map-<NN>.md`），
  commit 后归档文件字节冻结。归档成功即令 canonical 路径缺席；该 Map-absent 窗口
  是合法状态，由既有 Map-absent branch 处理
  （`.agents/contracts/brain/automation/planning-owner.md#/entities/project-stage-map-contract`），
  不是新状态、Gate 或 fact。成功后再执行同一请求被 typed 拒绝（source 已缺席）；
  恢复只重读 Git 事实，不重建 canonical Map 重跑。
  完整、精确、无歧义的 root-relative path set；不得把边界 CLI 当作 authority 或
  contract 语义判断者。
- `prototype-checkpoint`: 使用指定 Prototype worktree 与 expected branch；
  no-push、no-merge 约束由 Brain 保持，CLI 只建立本地边界。
- `runtime-repair`: packet 必须声明 governing recovery Contract、exact repair
  paths、pre-commit HEAD 和 test evidence；这是 Runtime/Host repair boundary，
  不是 Slice Commit，也不得包含 Stage、Receipt、Authority 或 Agent configuration。
- `frontend-merge`: **主仓写入序列化复用既有 owner**——`packages/runtime/src/mes/transaction.ts`
  的 per-canonical-root 事务锁（同一实现、同一路径公式、同一纪律；锁的键是
  canonical Project Root，不是 lane worktree）。本 Contract 只引用该 owner，
  **不复述**它的路径公式、文件内容、持锁/释放/死 owner 恢复口径——那些事实的唯一
  权威来源是 `transaction.ts` 本身与 MES 事务锁的既有文档。`frontend-merge`、
  普通/HITL boundary（公共 `boundary close` 适配层）、Integration apply、
  Evidence publish 与 full-Stage `artifact-archive` 事务都只是**消费**这把既有锁：
  拿到锁后才进入主仓写区，持有到事务结束；被他人持有 / owner 已死 / 锁不可读时
  按该 owner 的既有拒绝形态 typed no-write、零写、HEAD 不动，绝不自动夺取、
  绝不按超时判 stale。`expected_head` / 配置主分支身份由 Runtime 在锁内复读
  （不信调用者声明）；脏基线（含编辑中未提交的 HITL 写入）不是可证窗口，写前拒绝。
  **窗口的可判定证据**：同一把既有锁上，`integration apply` / `evidence publish` /
  普通（HITL）boundary 三者各自参与同一互斥——任一方持锁即本边界 typed no-write；
  另外**暂存区非空**视为某个写入方中断的未完成事务（HITL / integration / publish 的
  stage 残留），同样不是可证窗口。锁空闲不等于窗口成立：窗口依据仍是当前已验收
  handoff 范围；两者都不满足时各自具名拒绝。
Strict dirty gate: BEFORE any Git write (and before the CLI resolves the
commit path set), every actual dirty/untracked path must belong to the
selected boundary scope or be listed in `tolerated_paths`. A scope-external dirty
path — including an outside-only worktree where the declared/prefix scope has no
hits — fails closed with `BOUNDARY.SCOPE_VIOLATION` (never mis-reported as
`NO_CHANGES`) and leaves HEAD and the index unchanged; the CLI never resets,
unstages, or stashes. Explicit tolerated files remain dirty and are NEVER
selected/staged/committed; they are reported in the boundary result. For
`slice-output`, the current Slice committable paths plus the other-Slice declared
files are tolerated in the worktree, but other-Slice files are NEVER committed.

## Scope table

| Boundary Type | Scope rule |
|---|---|
| `baseline-authority` | `PRD.md`, `tech-spec/*`, `progress.md` |
| `stage-plan` | dirty paths under `delivery/stages/<stage-id>/` and the exact canonical Project Stage Map path `delivery/project-stage-map.md`; exact Brain-declared `tolerated_paths` may remain dirty but are never committed |
| `artifact-archive` | LEGACY form: exactly the two requested source/destination paths inside the same `delivery/stages/<stage-id>/`; Brain pre-executes the exact `git mv`; the CLI validates the already-staged pure rename (source tracked at pre-commit HEAD, destination absent, blob/mode preserved) and commits it with the stable message `artifact-archive: <stage-id>`. FULL-STAGE form: the staged rename set covers exactly the complete tracked inventory of `delivery/stages/<stage-id>/`, renamed by same relative suffix into `delivery/archive/<stage-id>/` (destinations absent at pre-commit HEAD and never existed in history; source inventory drift / cross-Stage / suffix drift / blob-mode change refuse) |
| `map-archive` | exactly the two canonical paths: rename source `delivery/project-stage-map.md` (tracked at pre-commit HEAD) and rename destination `delivery/archive/project-stage-map-<NN>.md` (absent at HEAD, never in Git history, two-digit zero-padded `<NN>` that is the NEXT rotation number after the existing archives); Brain pre-executes the exact `git mv`, the CLI validates the already-staged pure rename (blob/mode preserved byte-for-byte) and commits it with the stable message `map-archive: <NN>` |
| `authority-update` | explicit paths under approved authority roots |
| `workflow-contract-update` | explicit paths under `.agents/skills`, `.agents/contracts`, `.agents/agent_config.json`, `.opencode/agents` and `.pi/extensions` (no arbitrary `.pi` files) |
| `prototype-checkpoint` | explicit Prototype worktree paths with an expected branch |
| `stage-close` | dirty paths under `delivery/stages/<stage-id>/` and `progress.md` |
| `direct-fix` | explicit task-bounded paths |
| `runtime-repair` | explicit paths, excluding Stage/Receipt/Authority/agent configuration roots |
| `slice-output` | Work Packet path policy: `paths` is the committable scope; `other_slice_declared_files` is the tolerated-but-never-committable scope (overlapping prefixes fail `BOUNDARY.SLICE_POLICY_INVALID`); system-protected paths are always forbidden |
| `frontend-merge` | 规范主仓 + 规范主分支 + 干净基线 + `expected_head` 匹配；`batch` = 批次文件集（固定两端现算）∪ 一条 `delivery/frontend/<cycle>/batch-<batch-id>.json`，commit 双亲派生；`adoption` = 一条 `delivery/frontend/<cycle>/adoption-<blob-sha256>.json`；`delivery/frontend/**` 对其它类型与 Work Packet / Integration 只读 |

## CLI transaction

Brain invokes the CLI through the single public entry:

```text
node packages/runtime/dist/cli/proofloop.js boundary close --json '<closed request>'
```

The exact CLI argument encoding comes from this Contract and the current Runtime
CLI source (dispatcher/parser and operation-handler validation; the boundary
adapter is `packages/runtime/src/cli/proofloop-boundary.ts`, git mechanics in
`packages/runtime/src/git-boundary.ts`). The public `--help` currently exposes
only global usage/domain-list output, not operation-specific fields or closed
schemas, so it is not the operation-contract authority. Brain must not construct
a parallel Git command sequence. The CLI performs, in one transaction:

1. canonical root, HEAD, branch, index, status and request checks;
2. boundary-specific scope derivation;
3. `diff --check` and exact staging; for `artifact-archive` and `map-archive`, validation of the pre-staged exact rename set (no `git mv` by the CLI);
4. staged-set and cached-diff verification;
5. the canonical Git commit message and `git commit`;
6. post-commit HEAD and changed-file verification;
7. a structured result containing `pre_commit_head`, `commit_sha`,
   `commit_message`, `changed_files` and `dirty_after`,
   `tolerated_paths` (the exact dirty files left uncommitted). The RESULT KEY
   SET is closed and decided by ONE criterion — whether this Slice's
   accepted-Plan module scope is durably derivable:
   - **derivable** (`slice-output`, any lane Work + `plan_digest` + the Slice's
     Tasks declaring `execution_scope`; the caller may have declared `paths` or
     omitted it): **8 keys** — the seven above plus `plan_scope_crossings`, the
     tolerated level-1 paths, each `{path, task_ids, module_roots}` (the owning
     Task(s) of the same Slice and the module roots that tolerate it); `[]`
     when nothing was tolerated;
   - **not derivable** (no durable lane Work, no `plan_digest`, or no
     `execution_scope` for this Slice), and every other boundary type:
     **the original 7 keys**, byte-identical shape, no `plan_scope_crossings`
     field.

The CLI never stashes, resets, restores, rebases, merges, pushes, edits
artifact content, or writes a Receipt. In particular, a hook/commit failure
after staging does not trigger an implicit reset or unstage. Brain must
re-read `git status`, `git diff`, `git diff --cached`, HEAD and the CLI result
before choosing recovery.

## Result handoff

A successful boundary result is a Git fact, not business admission. Brain must:

1. verify the result against the freshly re-read Git facts;
   `tolerated_paths` is supporting mechanical evidence and is never a committable scope.
2. 对 `NORMAL`，仅在当前 Execute Flow 已授权且存在相应 accepted Plan / Work / Slice binding 的 Git lifecycle handoff 中，把机械结果交给适用的 `execute.git_candidate`（post-final-CV-PASS `slice-output`）、`execute.git_integration` 或 `execute.git_cleanup` semantic event，由 MES transaction layer materialize（`git_cleanup` 的常规载体是 public `wol cleanup` 的同一次调用：Runtime 半边先移除 worktree，MES 半边再经该唯一 materializer 物化；直连 `mes materialize` 只用于受控恢复 / 补记，判据不变，见 `tech-spec/contracts.md` §2.6.2）；不得把任意 boundary result 填入这些事件。Propose Authority / `authority-update` 与 pre-accept `stage-plan` 等非 lane 边界保留为准确 Git facts，由相应 Flow 按自身接纳入口消费；不要求先存在 accepted Plan/Work，不伪造通用 `boundary-result` 事件、不借历史 Stage/Work 写入 Execute facts。`MES_MAINTENANCE` 仅记入 Git + Git-tracked Plan/evidence，不写 MES；其中 `git_candidate` 的 `candidate_base_ref` 是机械 Git 事实——写时必须解析为 candidate commit 的 parent（derive-or-refuse，仅对新 fact，durable 重放保持幂等），`git_integration` 门读取时一律按 ref → commit → parent 链重推导 base，不信任存储副本；
3. continue from the current MES/Git facts plus the applicable canonical
   workflow / Flow Contract owner, not from a Receipt chain, a derived next
   action, or a status-carried Skill pointer.

## 受控 Flow Evidence purpose

非 Execute Flow 正式结果（Planning / Stage Review / Project terminal / HUMAN_REQUIRED）的发布是受控机械目的 `evidence-publish`（闭集；唯一 owner 见 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`）：只有公共 `evidence publish` 入口可以使用该 purpose；public `boundary close` 的 `BOUNDARY_TYPES` 闭集**不包含**该 purpose，caller 不能选择该目的或 destination（destination 由 Runtime 从 unit 身份推导）。该 purpose 的写入复用本 Contract 的既有机械保护（root/path/HEAD/index/dirty gate/allowed scope、`BOUNDARY.*` typed no-write、写前失败 HEAD/index/worktree 不变、不复位/不 unstage/不 stash），不新建第二 Git 提交实现；写入只发生在隔离/授权 root，不写 canonical `delivery/**`、不切换真实写 owner。

## Recovery and return codes

Boundary errors are fail-closed and carry a `BOUNDARY.*` code. Brain handles
`HEAD_MISMATCH`, `INDEX_NOT_EMPTY`, `SCOPE_VIOLATION`, `DIFF_INVALID`,
`COMMIT_FAILED`, `POST_COMMIT_INVALID` and policy failures by re-reading the
current durable state and routing a recovery decision; it must not guess a
rollback. A partially staged index is a fact to inspect, not an instruction to
reset.

For `slice-output`, a `POST_COMMIT_INVALID` whose cause is specifically a
attempt-scoped candidate ref (`proofloop-<stage>-<slice>-<attempt-scope>`) establishment/confirmation
failure is a typed recovery stop: the candidate commit is already durable and
is PRESERVED, it never enters `READY_TO_INTEGRATE`, and recovery must not
re-run the full boundary request, force-update or delete-and-recreate the ref,
or port via `direct-fix`. There is no public ref-only recovery seam, so no
automatic ref-only recovery is claimed — Brain re-reads the durable Git facts
(commit present, ref absent or mismatched) and routes a typed recovery
decision. Any OTHER post-commit `POST_COMMIT_INVALID` for `slice-output` (e.g.
the committed changed-file set being empty or containing a protected path, a
committed-path drift from the validated boundary, or a dirty-after detection
failure) is not a ref failure and follows the general re-read/recovery
semantics above.

After a pure Runtime interruption, the same request may be retried only when
HEAD, index, worktree and changed-file set are byte-for-byte unchanged. Any
other interruption or input change requires a fresh request and fresh Runtime
facts.

## Prohibited actions

- Direct write Git commands on the canonical/project repository from Worker, CV, Reviewer, Prototype or any Agent
  other than the two pre-staged-rename exceptions — `artifact-archive` (Brain
  pre-executes the legacy single rename, or the controlled Runtime archive
  transaction performs the full-Stage batch; the `delivery/archive` root is
  read-only for every other writer) and `map-archive` (Brain pre-executes the
  exact Map rename to `delivery/archive/project-stage-map-<NN>.md`, which is
  read-only for every other writer; the legacy `delivery/stage-map-archive` root
  is read-only for every writer, `map-archive` included);
- `git add .`, broad staging, implicit path expansion or a second scope policy;
- treating `dirty_after`, checkbox state, progress text or agent narrative as
  admission, Gate, Receipt or Manifest fact;
- introducing Gate/Review/Manifest/Receipt/admission semantics into this
  contract — it is mechanical root/path/index/dirty/allowed scope/commit/worktree only.
