# Extension state machines

This document lists every state machine in `apps/extension`, explicit or implicit. Each section
gives the states, the invariants, and a transition table. The last sections list the invalid
states that the code could reach, with evidence and fix status, and the accepted limits.

Terms follow [GLOSSARY.md](../GLOSSARY.md). "Background" is the service worker in
`entrypoints/background.ts`. "Journal" is the per-window `MutationHistory` record.

## Overview

```text
 popup / options                 background (service worker)                 browser
┌──────────────┐  runtime msg  ┌─────────────────────────────────────┐   ┌──────────────┐
│ UI machines  │──────────────▶│ M5 request/reply                    │   │ storage.sync │
│ (M6, M7, M8) │◀──────────────│   ├─ M4 prefs FIFO ─────────────────┼──▶│   prefs      │
└──────────────┘               │   └─ M2 scheduler (FIFO + barrier)  │   ├──────────────┤
 commands / menus ────────────▶│        └─ M1 journal per window ────┼──▶│storage.session│
                               │        └─ M3 extract (no journal)   │   │ mutation:<id> │
                               └─────────────────────────────────────┘   └──────────────┘
```

| ID | Machine | Owner | Kind | Durable |
| --- | --- | --- | --- | --- |
| M1 | Window journal | `lib/mutation.ts`, `lib/mutation-history.ts` | Explicit (data) | `storage.session` |
| M2 | Mutation scheduler | `enqueue`, `enqueueExclusive` in `lib/mutation.ts` | Implicit (promises) | Memory |
| M3 | Extract | `executeExtract`, `executeExtractAll` | Implicit | None |
| M4 | Prefs writer | `commitPrefsPatch` in `lib/storage.ts` | Implicit (promise tail) | `storage.sync` |
| M5 | Runtime request | `lib/runtime.ts` | Implicit | None |
| M6 | Popup | `entrypoints/popup/App.tsx` | Explicit reducer + local state | None |
| M7 | Options save | `entrypoints/options/App.tsx` | Explicit reducer | None |
| M8 | Async action | `hooks/use-async-action.ts` | Implicit | None |
| M9 | Worker lifecycle | `entrypoints/background.ts` | Implicit | None |

## M1. Window journal

Storage key `mutation:<windowId>` in `browser.storage.session` holds `{ undo?, pending? }`.
`parseHistory` drops any field that fails validation, so a malformed record reads as a smaller
valid state.

### States

| State | `undo` | `pending` | `pending.recoverTo` | `pending.reopening` | Popup shows |
| --- | --- | --- | --- | --- | --- |
| `Empty` | absent | absent | – | – | no Undo |
| `Committed` | present | absent | – | – | Undo |
| `Forward` | any | present | absent | absent | Recover |
| `Restoring` | any | present | present | absent | Recover |
| `Reopening(t)` | any | present | present | target id `t` | Recover |

`pending.reopened` (old id → new id) can be present in `Restoring` and `Reopening`. `Forward`
is a sort, tidy, or dedupe in flight or interrupted. `Restoring` is an undo in flight or
interrupted.

### Invariants

1. I1: Every snapshot in the record has `windowId` equal to the key's window.
2. I2: `RestorePoint.close` ids are unique and absent from that point's snapshot.
3. I3: `reopened` and `reopening` exist only with `recoverTo`.
4. I4: Each `reopened` key is a tab id in `recoverTo.snapshot`. Each value is in
   `before.close` and not in `recoverTo.close`. Values are unique.
5. I5: `reopening` is a tab id in `recoverTo.snapshot` that has no `reopened` entry.
6. I6: While `pending` exists, only `undo` may run in that window. Others reject with
   `RECOVERY_REQUIRED`.
7. I7: Only M2 tasks write the record. Readers outside M2 (`getMutationState` in the popup,
   the extract-all gate) never write.

`parsePendingMutation` enforces I1 to I5. `executeNow` enforces I6. I7 holds after the legacy
migration was removed (finding F4).

### Transitions

| From | Event | Guard | To | Code |
| --- | --- | --- | --- | --- |
| `Empty`/`Committed` | sort, tidy, dedupe starts | dedupe has ≥1 close | `Forward` | `beginPlan` |
| `Empty`/`Committed` | dedupe starts | nothing to close | unchanged | `executeDedupe` early return |
| `Forward` | realize + observe finish | receipt changed | `Committed(before)` | `finishPlan` |
| `Forward` | realize + observe finish | receipt unchanged | prior `undo`, or `Empty` | `finishPlan` |
| `Forward` | effect throws, or worker stops | – | `Forward` (kept) | no catch |
| `Forward` | sort, tidy, dedupe, extract | – | `Forward`, request rejects `RECOVERY_REQUIRED` | `executeNow` |
| `Committed` | undo starts | – | `Restoring(recoverTo = undo)` | `prepareUndo` |
| `Forward` | undo starts | – | `Restoring(recoverTo = pending.before)` | `prepareUndo` |
| `Empty` | undo | – | `Empty`, result `undone: false` | `prepareUndo` |
| `Restoring` | retry undo | – | `Restoring` (same baseline) | `prepareUndo` |
| `Restoring` | target tab missing, has URL | – | `Reopening(t)` | marker save |
| `Reopening(t)` | `tabs.create` returns id | – | `Restoring` + `reopened[t]` | journal save |
| `Reopening(t)` | `tabs.create` rejects, first try | – | `Reopening(t)` (kept), request rejects | rethrow |
| `Reopening(t)` | `tabs.create` rejects on retry | no adoptable tab | `Restoring`, `t` skipped | F1 fix |
| `Reopening(t)` | retry finds 1 new tab with `t`'s URL | – | `Restoring` + adopt | `adoptInterruptedReopen` |
| `Reopening(t)` | retry finds ≥2 such tabs | – | `Reopening(t)`, `RECOVERY_AMBIGUOUS` | `adoptInterruptedReopen` |
| `Reopening(t)` | `t` has empty URL | – | `Restoring` | `adoptInterruptedReopen` |
| `Restoring` | realize + observe finish | receipt changed | `Committed(before)` (redo point) | `finishPlan` |
| `Restoring` | realize + observe finish | receipt unchanged | prior `undo`, or `Empty` | `finishPlan` |
| any | extract (one window or all) | – | unchanged | extract writes no journal |
| any | window closes | – | record stays until browser restart | no listener |
| any | browser restart, extension update | – | `Empty` | `storage.session` is cleared |

## M2. Mutation scheduler

`windowTails` maps a window id to the tail promise of its FIFO. `wideBarrier` is the tail of
the last all-windows extract.

### States

| State | Meaning |
| --- | --- |
| `Idle(w)` | No entry for window `w` in `windowTails` |
| `Busy(w)` | Entry for `w`; tasks run one at a time |
| `BarrierOpen` | `wideBarrier` is resolved |
| `Writer` | An all-windows extract waits for or holds the barrier |

### Invariants

1. S1: Tasks for one window run in FIFO order and never overlap.
2. S2: A writer starts only after every reader enqueued before it settles.
3. S3: A reader enqueued after a writer starts only after that writer settles.
4. S4: A failed task never blocks later tasks (`allSettled` and swallowed tails).
5. S5: A settled tail or barrier clears its slot only if no later task replaced it.
6. S6: State is memory only. A worker restart loses queued tasks, and the M1 journal of the
   task that was running stays as `Forward` or `Restoring`.

### Transitions

| From | Event | To |
| --- | --- | --- |
| `Idle(w)` | `enqueue(w)` | `Busy(w)`, waits for `wideBarrier` |
| `Busy(w)` | `enqueue(w)` | `Busy(w)`, new tail chained |
| `Busy(w)` | last tail settles | `Idle(w)` |
| `BarrierOpen` | `enqueueExclusive` | `Writer`, waits for all current tails |
| `Writer` | `enqueueExclusive` | `Writer`, chained after the previous barrier |
| `Writer` | last barrier settles | `BarrierOpen` |

The tests in `describe("mutation queue")` and the two serialization tests in
`describe("all-windows extract")` cover S1 to S5.

## M3. Extract

Extract has no journal. It runs inside M2 and returns an observed receipt.

| Step | One window | All windows |
| --- | --- | --- |
| Gate | M1 `pending` of `windowId` (I6) | `pending` of each source window that holds a match |
| Match | `matchedIds` on the window | `matchedIds` on every normal window |
| Effect | `moveTabsToNewWindow` (focused) | same, unfocused, ordered by window then index |
| Observe | ids no longer in `windowId` | ids no longer in their origin window |

`moveTabsToNewWindow` seeds the window from the first tab that `windows.create` accepts. It
skips tabs that fail to move. A partial move is a valid end state with an accurate count.

## M4. Prefs writer

`prefsWriteTail` serializes each patch as read → validated merge → write in the background
([ADR-0005](adr/0005-single-writer-prefs.md)).

| From | Event | Guard | To |
| --- | --- | --- | --- |
| Idle | patch | invalid | reject `INVALID_REQUEST`, no write |
| Idle | patch | valid | Writing |
| Writing | patch | valid | queued behind the tail |
| Writing | write settles | – | next patch or Idle |

Invariant P1: within one browser, no patch reads prefs that an earlier patch has not yet
written. Across devices, Chrome Sync stays last-write-wins.

## M5. Runtime request

| Step | Event | Result |
| --- | --- | --- |
| Listener | message not owned (no `v: 1` + `requestId`) | ignored, other listeners may answer |
| Listener | owned but malformed | `INVALID_REQUEST` reply |
| Listener | handler throws or rejects | error reply with a protocol code, else `INTERNAL_ERROR` |
| Listener | handler resolves | `ok: true` reply |
| Client | reply malformed or `requestId` differs | throws `invalid background response` |
| Client | `ok: false` | throws `Error` with `code` |

Invariant R1: a closed popup never cancels a background task. The task finishes, and the reply
is dropped.

## M6. Popup

### Data and recovery

| State | Condition | UI |
| --- | --- | --- |
| `Loading` | `data === null`, tone not error | skeleton |
| `LoadFailed` | `data === null`, tone error | error toast |
| `Empty` | ≤1 tab, no undo, one window | empty block |
| `Ready` | `data.recoveryRequired === false` | all actions |
| `NeedsRecovery` | `data.recoveryRequired === true` | Recover pill and banner, mutations disabled |
| `Busy` | `pending === true` (M8) | all controls disabled |

Invariant U1: after any mutation request settles, `data` is re-read, so `recoveryRequired`
matches the M1 journal. Before the F2 fix, a failure skipped the re-read.

| From | Event | To |
| --- | --- | --- |
| `Loading` | `getPopupData` resolves | `Ready`, `NeedsRecovery`, or `Empty` |
| `Loading` | `getPopupData` rejects | `LoadFailed` |
| `Ready` | action click | `Busy` |
| `Busy` | request resolves | re-read data, success toast |
| `Busy` | request rejects | error toast, re-read data; recovery toast if the journal is pending |
| `NeedsRecovery` | Recover click | `Busy` (undo request) |

### Dedupe arm

| From | Event | To |
| --- | --- | --- |
| `Disarmed` | click Close duplicates | `Armed`, 4 s timer |
| `Armed` | click again | `Disarmed`, dedupe request |
| `Armed` | timer, Esc, or any other action | `Disarmed` |

### Extract scope and cross-window cache

| From | Event | To |
| --- | --- | --- |
| first load | ≤1 tab and >1 window | scope `all` |
| scope `all`, cache `null` | effect runs | fetch; `Loaded` unless the scope changed first |
| `Loaded` | extract request resolves | cache `null`, refetch if scope is `all` |
| any | all-windows extract moves tabs | `newWindowId` set, Show new window shown |

## M7. Options save

| From | Event | To |
| --- | --- | --- |
| Loading | `getPrefs` resolves, or a storage change arrives | prefs replaced |
| Loading | `getPrefs` rejects | load error shown |
| Ready | control change | `saveStarted` (error cleared), M8 `pending` |
| Saving | background reply | `saveSucceeded`, Saved chip for 1.6 s |
| Saving | rejection | `saveFailed` |

Every control is disabled while `pending`, so one page sends one patch at a time.

## M8. Async action

`run` sets `pending`, awaits the action, routes a rejection to `onError`, and always clears
`pending`. When `pending` clears and focus fell to `body`, focus returns to the element that
started the run. Invariant A1: a thrown action can never leave `pending` set.

## M9. Worker lifecycle

Each worker start calls `setupContextMenus`, which removes and recreates all menus. Commands
and menu clicks resolve a window id and call `executeMutation` directly. Their failures surface
only as unhandled rejections in the worker console, by design.

## Findings

Ranked by impact. Each finding was reproduced by a test that failed before the fix.

| ID | Impact | Invalid state or transition | Evidence | Status |
| --- | --- | --- | --- | --- |
| F1 | High | M1 `Reopening(t)` was absorbing. A refused `tabs.create` rethrew on every retry, so I6 blocked sort, tidy, dedupe, and extract in that window until it closed. | Chrome 118+ refuses `file://` navigation from the tabs API without file access. Dedupe of a local PDF, then Undo, reaches it. Test: `skips a tab the browser refuses to reopen on retry instead of deadlocking recovery`. | Fixed in `executeUndo` |
| F2 | High | M6 violated U1. A failed request set a generic "Try again" toast and never re-read data, so the Recover pill stayed hidden while every retry failed with `RECOVERY_REQUIRED`. The per-window message was developer text. | Any realize rejection (a tab closed during the run) leaves `Forward`. Test: `reloads and offers recovery after a mutation fails mid-change`. | Fixed in `runWithStatus`, `recoveryRequired` message |
| F3 | Medium | M1 `Restoring` retry threw `TypeError` in `measurePlan`. A tab reopened by an earlier attempt is absent from the baseline, and `beforeTabs.get(id)!` failed when the user had grouped it. | The throw came after realize, so the next retry succeeded. Test: `measures an undo retry that ungroups a tab the earlier attempt reopened`. | Fixed in `measurePlan` |
| F4 | Low | I7 was violated. `loadMutationHistory` migrated `undo:<id>` and wrote from read-only callers such as the popup. | `storage.session` is cleared on every extension update, so the legacy key cannot exist. The code was dead. | Removed |

## Accepted limits and open risks

These states are reachable and not fixed in this change.

1. Undo after extract reopens the extracted tabs by URL, which duplicates them. ADR-0006 keeps
   this out of scope for both extract paths.
2. Two new tabs with the target URL after an interrupted reopen give `RECOVERY_AMBIGUOUS`.
   ADR-0003 accepts this.
3. A closed window keeps its `mutation:<id>` record until browser restart. Window ids are not
   reused in a session, so the record is never read again. It only uses `storage.session` quota.
4. Options builds a `regexPresets` patch from its local list. A preset change from another
   options tab that lands between render and click is overwritten, or a delete removes the
   wrong index. Same-device edits normally sync through `onPrefsChanged` first.
5. If a mutation succeeds and the popup's re-read fails, the popup shows the generic failure
   toast for a change that happened.
6. The popup reads M1 once at open. A command or menu mutation while the popup is open is not
   reflected until the next action re-reads data.
