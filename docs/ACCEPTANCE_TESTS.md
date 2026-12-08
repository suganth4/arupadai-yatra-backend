# Acceptance tests and worked fixtures
All amounts below are paise. Use generated UUIDs; aliases are explanatory. Isolated test DB and fake SMS/storage only. Each test asserts HTTP response AND DB state; assert no writes for rejected operations. Test concurrent transactions with independent connections.

## Fixture A: full family settlement
Organizer U0 creates T1, membership M0 ADMIN nonparticipant weight 0. Adult target 10000, child target 5000. Three adults M1 Saravanan, M2 Meena, M4 Senthil and child M3 Kavin (guardian M1). Child userId/contactPhone null. M1 can initially be manual. Collections C1=10000 M1 payer M1, C2=10000 M2 payer M2, C3=5000 M3 payer M1, C4=10000 M4 payer M4. One group-funded expense E1=28000, payer null. Total 35000, cash 7000, weights 7, count 4; organizer excluded. Final share M1=8000 M2=8000 M3=4000 M4=8000. Net 2000/2000/1000/2000. Finalize with current revision. Refund M1=2000; M3=500 counterparty M1. Cash=4500, returned=2500, child PARTIALLY_RETURNED outstanding 500. Refund child another 500 -> RETURNED; other adults 2000 each -> zero cash and all returned. Close -> CLOSED. Verify all transaction rows remain distinct and child has independent settlement. No payments sent by backend.

## Fixture B: underpayment
Same as A, C4=5000 instead of 10000. Expected target 35000, actual 30000, pending contribution 5000, expenses 28000, cash 2000. Net 2000/2000/1000/-3000; refund total 5000 and due 3000. Reject refunds exceeding available cash; collect due first (3000), then pay refunds 5000, cash zero. Do not treat pending contribution 5000 as final due.

## Fixture C: personal expense
A, replace 5000 of expense with MEMBER_FUNDS expense paid by M1. Total expenses 28000, group expense 23000, cash 12000. M1 net 7000, M2 2000, M3 1000, M4 2000; refund sum 12000. No duplicate reimbursement. Test invalid payer null, cross-trip payer, nonparticipant payer, group expense with payer. Rounding test E=100 paise weights 2,2,1,2 -> floors 28,28,14,28; leftover 2 to first two adults by stable UUID ascending; shares sum 100. Test very large integer values without JS number conversions and reject overflow.

## Required test matrix
| ID | Scenario | Expected result |
|---|---|---|
| A01 | Request OTP new number | 202; no User or TripMember |
| A02 | Wrong OTP five times | failed attempts persisted; subsequent correct code rejected |
| A03 | Expired/consumed OTP | rejected; no session |
| A04 | Concurrent correct OTP verification | exactly one consumes challenge |
| A05 | OTP correct, first user | registration grant only; name required |
| A06 | Complete profile twice/concurrently | one user and one grant consumption; no overwrite |
| A07 | Returning OTP | same user ID, no new member |
| A08 | Refresh rotates; old refresh reused | revoke family; old access rejected |
| A09 | Disabled user, revoked session, invalid JWT | 401; no data |
| A10 | Resend cooldown/IP/global quota | 429; no extra send |
| A11 | Provider fails | challenge FAILED; no fake SENT |
| A12 | Production configured mock | startup fails |
| T01 | Create trip transaction | trip, admin, one invitation, six visits or none on failure |
| T02 | Same idempotency key same body | same result; one trip |
| T03 | Same key different body/actor | 409 (or auth rejection); no replay leakage |
| T04 | Rotate code | old invalid; new valid; memberships intact |
| T05 | Authenticated join valid code twice | single member, unchanged ID |
| T06 | Invalid/expired/revoked code | reject; no member |
| T07 | Manual adult M1 later joins verified phone | same M1 ID; existing child and collections intact |
| T08 | No phone match | CHOICE_REQUIRED; no insert until confirmNew or private claim |
| T09 | Private claim wrong phone/trip, expired/reused | reject; no reassignment |
| T10 | Claimed by another user / duplicate or shared phone | 409; no auto-merge |
| T11 | Removed membership rejoins | reject; no silent reactivation |
| F01 | Add child valid guardian | no user, weight 1, child rate |
| F02 | Cross-trip/child/removed/nonparticipant guardian | reject |
| F03 | Guardian account linked later | child access now derived from guardian member ID |
| F04 | Ordinary adult attempts another adult's payments | no disclosure |
| F05 | Remove guardian with children or active financial records | 409 |
| F06 | Change default rate | existing target unchanged |
| F07 | Family payment allocated separately | sum exact, no aggregate duplicate |
| F08 | Duplicate collection retry | one record, identical response |
| F09 | Stale version edit | 409; original unchanged |
| F10 | Void collection causes negative cash | reject |
| F11 | Nonadmin writes collection/expense/refund | 403 |
| F12 | Cross-trip expense/member ID | 404 or business rejection; no write |
| S01 | Fixtures A/B/C | exact totals and per-person values |
| S02 | Remainder allocation | deterministic and sum exact |
| S03 | Finalize stale financeRevision | 409; no snapshot |
| S04 | Concurrent finalize and edit | serialized; no stale snapshot |
| S05 | Concurrent duplicate finalize | one run only |
| S06 | Post-lock roster/expense/collection edit or new join | 409 |
| S07 | Child partial refund to guardian | correct counterparty and remaining balance |
| S08 | Excessive refund / wrong direction / unrelated recipient | reject |
| S09 | Concurrent refund attempts | total cannot exceed entitlement or cash |
| S10 | Void wrong bookkeeping record | audit; recomputed status and cash |
| S11 | Void due makes cash negative | reject |
| S12 | Close before all balances cleared | 409 |
| S13 | Close after all balances cleared | CLOSED; later writes denied |
| R01 | Receipt invalid file or oversized | reject, no orphan |
| R02 | Cross-trip receipt download | denied, no signed URL |
| R03 | Temple seed twice | six unique rows |
| R04 | Journey/member access | correct role-scoped reads |
| D01 | OpenAPI references and paths valid | lint passes |
| D02 | Swagger UI and JSON | dev 200; production disabled |
| D03 | Documented route vs actual route | no undocumented mismatches; DTO examples valid |
| D04 | Build and start compiled app | health 200; readiness reflects DB |

## Definition of done
PR includes reviewed migration(s), updated schema/seed, modules, env example, OpenAPI, Swagger mount, tests and README. Run npm ci, prisma validate/generate, migrate on isolated DB, lint, typecheck, tests, docs lint, build and smoke. Record actual evidence. No live deployment or SMS charges without user approval.
