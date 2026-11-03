# Verification and demo plan

Run two independent PostgreSQL databases and real service APIs. Use barriers and separate connections to create overlap, and inspect committed rows and journals after requests finish. Use Mailpit for email evidence.

| Case | Stimulus | Required evidence |
|---|---|---|
| TC-CON-01 | One account with 1,000,000 VND, two distinct debts of 800,000 VND, concurrent valid OTP authorizations | One committed debit and one accepted invoice, 200,000 VND remains, loser FAILED, losing guard absent. |
| TC-CON-02 | Two funded accounts and one obligation with concurrent valid authorizations | Observe one guard and one debit even while University is paused. After release, exactly one settlement, losing account untouched. |
| TC-CON-03 | Send distinct University confirmation keys for one eligible obligation directly in an integration test | One acceptance and one terminal rejection, one settlement row. |
| Guard rollback | Fail debit or journal insertion after guard insertion | No committed guard, debit, journal or confirmation work. |
| Crash after debit commit | Terminate Banking before University call | Restart drains durable work and completes one debit and settlement. |
| Lost University acknowledgment | Drop response after commit | Inquiry or same-key replay returns acceptance. No credit. |
| Duplicate OTP and University requests | Race matching keys and altered fingerprints | Stable replays, conflicts for altered inputs, one authorization, debit and acceptance. New key cannot reuse OTP. |
| Concurrent recovery workers | Expire a lease while first worker remains active | One state effect despite duplicate calls. Stale completion cannot overwrite newer state or finish a re-leased work item. |
| Reversal races confirmation | Persist definitive rejection, delay one retry until reversal begins, then replay same key | University still rejects. One linked credit even with competing reversal workers. No PAID for rejected operation. |
| Stale lookup | Change University eligibility after revalidation but before confirm | University rejects atomically. Banking remains REFUND_PENDING during injected credit failure, then reaches REVERSED with net zero effect. Independently test wrong obligation ID, amount and version. |
| Outage or missing inquiry result | Pause University before and after debit | Before debit PROCESSING preserves funds. After debit status stays pending and guard held. A 404 inquiry or timeout never triggers reversal. |
| Reconciliation | Interrupt work and inject mismatched evidence | Recover from durable matching evidence. Contradictions are escalated without posting a credit or success. |
| OTP lifecycle | Force collision, expiry boundary, wrong payer or payment, and attempt exhaustion | Unique active codes and one successful authorization, at most five minutes, protected storage. |
| Completion and receipt | Read balance, tuition and history after success, then inject mail failure | Fresh reads reflect committed debit, PAID and SUCCEEDED. Receipt work retries independently. |

Demo the web path from login and MSSV lookup through OTP, pending status and success. Show history and receipt, both real database races, recovery after debit crash and a definitive rejection followed by reversal. Document the test commands and fixture reset in the implementation phase.
