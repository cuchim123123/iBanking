# Accepted decisions

Owner approved the external Banking and University ownership on 2026-11-04 and subsequently approved hold-first processing, asynchronous confirmation and durable deadline closure.

| Decision | Accepted outcome |
|---|---|
| D-01 and D-02 | University seeds one full immutable issued obligation per MSSV. |
| D-03 | Banking owns holds, capture, ledger and history. University owns tuition and PAID. |
| D-04 | Consume OTP on durable Banking authorization. After dispatch, capture on matching acceptance and release on matching rejection or closure. |
| D-09 | Banking commits a receipt intent with SUCCEEDED and retries mail independently. |
| D-14 | Banking revalidates with University and uses a bounded asynchronous acceptance window with durable closure. |

All payers use one Banking system. The [accepted ADR](adr/0006-hold-first-async-university-settlement.md) records the guard and recovery model.
