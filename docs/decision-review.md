# Accepted decisions

Owner approved external Banking and University ownership on 2026-11-04, hold-first processing with bounded closure under ADR-0006, and **Enterprise Scale-Out Architecture** updates under [ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md).

| Decision      | Accepted outcome                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| D-01 and D-02 | Tuition seeds one full immutable issued obligation per MSSV.                                                                               |
| D-03          | Banking owns holds, capture, ledger, payment workflow. Tuition owns obligations/PAID. Student Management owns canonical student roster.    |
| D-04          | Consume OTP on durable Banking authorization. After dispatch, capture on matching acceptance and release on matching rejection or closure. |
| D-09          | Banking commits a receipt intent with SUCCEEDED and retries mail via Kafka (`banking.email.requests.v1`) independently.                    |
| D-14          | Banking revalidates with Tuition and uses a bounded asynchronous acceptance window with durable closure; never coupled to Student API.     |
| D-15          | Consolidated Payment History & Timeline uses a **MongoDB Replica Set (`rs0`)** fed via Kafka from Banking, Tuition, and Student CDC.       |

All payers use one Banking system. [ADR-0006](adr/0006-hold-first-async-university-settlement.md) and [ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md) record the financial guard, bounded context split, and MongoDB projection model.
