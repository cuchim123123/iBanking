# Accepted decisions

Owner approved the external Banking and University design on 2026-11-04.

| Decision | Accepted outcome |
|---|---|
| D-01 and D-02 | University seeds one full immutable issued obligation per MSSV. |
| D-03 | Banking owns debit, ledger and history. University owns tuition and PAID. |
| D-04 | Consume OTP on durable Banking authorization. After debit, reverse only on matching durable University rejection. |
| D-09 | Banking commits a receipt intent with SUCCEEDED and retries mail independently. |
| D-14 | Banking revalidates with University and requires confirmed acceptance before success. |

All payers use one Banking system. The [accepted ADR](adr/0005-external-banking-tuition-settlement.md) records the guard and recovery model.
