# 00 — Literal Assignment Analysis and Scope Boundaries

## Evidence reference notation

- `A1`: Assignment screenshot page 1, beginning with “DỰ ÁN GIỮA KỲ / PHÂN HỆ ĐÓNG HỌC PHÍ CỦA ỨNG DỤNG iBanking”.
- `A2`: Assignment screenshot page 2, continuing tuition-payment screen, OTP and successful payment.
- `A3`: Assignment screenshot page 3, headed “5. Tính nhất quán của giao dịch”, then eight required deliverables.
- `R1`: Rubric PDF p.1, criteria 1–6 (first row of concurrency).
- `R2`: Rubric PDF p.2, concurrency remainder, UI and documentation/deployment/demo.
- `R3`: Rubric PDF p.3, target-score bands and score caps.

The source itself is Vietnamese. This project pack paraphrases accurately into English; retain these identifiers for traceability. If an agent has access to the source images/PDF, inspect them before changing a requirement.

## Explicit business facts

| ID   | Evidence           | Literal meaning for implementation                                                                                                                                                               |
| ---- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A-01 | A1 introduction    | Simulate the _tuition-payment submodule_ of an iBanking app. A payer may pay their own tuition or another TDTU student's tuition.                                                                |
| A-02 | A1 §1              | Login with **username and password**; user registration is **not required**.                                                                                                                     |
| A-03 | A1 §1              | Account information shows full name, telephone, email, available balance and transaction history.                                                                                                |
| A-04 | A1 §2.a            | Payer's full name, telephone and email are automatically populated from the authenticated account and cannot be edited.                                                                          |
| A-05 | A1 §2.b + A2 intro | Payer enters MSSV; system retrieves and displays the student name and the tuition amount owed.                                                                                                   |
| A-06 | A2 intro           | **Only full tuition payment** is permitted; partial payment is not supported.                                                                                                                    |
| A-07 | A2 §2.c            | Payment information shows payer's available balance, payable amount and system terms/agreements.                                                                                                 |
| A-08 | A2 §2.c            | Transaction allowed only if tuition debt exists, has not been paid and available balance is at least the amount owed. Confirmation is enabled only if all required fields are present and valid. |
| A-09 | A2 §3              | After confirmation, system emails an OTP to the payer's email.                                                                                                                                   |
| A-10 | A2 §3              | OTP is tied to a specific transaction; must differ from the OTPs of **other currently valid transactions**; expires in **at most 5 minutes**; may be used successfully once.                     |
| A-11 | A2 §3              | User enters OTP and confirms for the final time. Processing continues only if OTP valid and unexpired.                                                                                           |
| A-12 | A2 §4              | After successful OTP verification, recheck transaction and balance; debit payer; mark tuition paid; save transaction/history; send confirmation email; finish and display outcome.               |
| A-13 | A3 §5              | Concurrent transactions on one account must not spend beyond available balance.                                                                                                                  |
| A-14 | A3 §5              | Concurrent payers targeting the same tuition debt/MSSV must result in **one successful tuition payment only**.                                                                                   |
| A-15 | A3 §5              | After completion, account balance, tuition status, and transaction history reflect the final result correctly.                                                                                   |

## Explicit submission/engineering deliverables

| ID     | Evidence        | Required artifact or behavior                                                            |
| ------ | --------------- | ---------------------------------------------------------------------------------------- |
| DEL-01 | A3 req.1, R1    | Use Case Diagram and Entity Relationship Diagram (ERD).                                  |
| DEL-02 | A3 req.2, R1    | Microservices Architecture Diagram; identify services, responsibilities, communications. |
| DEL-03 | A3 req.3, R1    | REST APIs with URI, method, input/request, output/response and HTTP status codes.        |
| DEL-04 | A3 req.4, R1    | SQL and/or NoSQL database design AND implementation.                                     |
| DEL-05 | A3 req.5, R1    | Working service APIs for the described workflows.                                        |
| DEL-06 | A3 req.6, R1/R2 | Transaction/concurrency solution and a working demonstration of both specific races.     |
| DEL-07 | A3 req.7, R2    | Integrated UI (preferably web) covering main flow.                                       |
| DEL-08 | A3 req.8, R2    | Install, run and use instructions; presentation/demo.                                    |

## What the assignment does NOT specify

It does **not** mandate a JavaScript framework, programming language, exact number of services, precise student-ID format, number of tuition invoices per student, semesters, fee-adjustment policy, internal bank account number format, amount/currency type, OTP length, email provider, retry limit, performance SLA, uptime, message broker, CDC, eventual consistency, Saga, CQRS, event sourcing, or an admin interface.

**Do not turn assumptions into fake lecturer requirements.** Proposed defaults are in the decisions register; important unresolved ones require approval.

## Semantic ambiguities requiring deliberate decisions

1. “Khoản học phí” refers to a tuition debt. Whether there is one per MSSV for the whole demo or a semester-specific invoice is unspecified. A canonical `invoiceId` is useful but not mandated.
2. “Số dư khả dụng” means available balance, but the assignment does not distinguish ledger balance vs holds/reservations. For a no-hold simulation, available balance may equal posted balance.
3. “OTP ... sử dụng thành công một lần” does not dictate whether a _failed_ balance check consumes the OTP. The policy must be designed and tested.
4. It demands an OTP _different from active OTPs in other transactions_ — a stronger rule than merely unique transaction IDs.
5. “Cập nhật khoản học phí ... đã thanh toán” is a strong consistency requirement but does not require that a separately deployed Tuition service own the mutable `PAID` column.
6. What to do if payment commits but confirmation email fails is not specified; the safe engineering policy is to preserve financial success and retry email separately.

## Critical interpretation to protect data consistency

A design where an independent Wallet DB commits a debit, then a separate Tuition DB commits `PAID`, **without** a Saga/reconciliation strategy, does not meet A-15. A single ACID local transaction is only valid for tables within one transactional database. Never advertise cross-service atomicity merely because each service uses PostgreSQL.
