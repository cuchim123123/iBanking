# 09 — Diagram Plan, Source Files and Review Gates

## 1. Required vs recommended diagrams

| Sequence | Diagram | Source expectation | Suggested tool | Path to generate |
|---|---|---|---|---|
| 1 | **Use Case Diagram** | `[A]` `[R]` **mandatory** | PlantUML | `docs/diagrams/01-use-case.puml` |
| 2 | **ERD** | `[A]` `[R]` **mandatory** | DBML / dbdiagram | `docs/diagrams/02-erd.dbml` |
| 3 | **Microservices Architecture Diagram** | `[A]` `[R]` **mandatory** | Structurizr C4 / Mermaid | `docs/diagrams/03-architecture.mmd` or `workspace.dsl` |
| 4 | Domain / Context Map | `[P]` strongly recommended for DDD | Mermaid / PlantUML | `docs/diagrams/04-context-map.mmd` |
| 5 | Payment State Machine | `[P]` strongly recommended | Mermaid | `docs/diagrams/05-payment-state.mmd` |
| 6 | Payment Sequence Diagram | `[P]` strongly recommended | Mermaid | `docs/diagrams/06-payment-sequence.mmd` |
| 7 | Concurrency / Transaction Flow | `[P]` strongly recommended for defense | Mermaid | `docs/diagrams/07-concurrency.mmd` |
| 8 | Deployment Diagram | `[P]` for operation/demo | C4 / Mermaid | `docs/diagrams/08-deployment.mmd` |

**Rule:** Diagrams must reflect *implemented* service/process and schema ownership. Update source diagrams after architectural changes. Never submit a diagram that shows an atomic cross-database transaction without explaining its distributed coordination.

## 2. Use Case Diagram — initial PlantUML skeleton

```plantuml
@startuml
left to right direction
actor "iBanking User / Payer" as User
actor "Email Service" as Email
rectangle "Tuition Payment System" {
  usecase "Log in" as UCLogin
  usecase "View account details" as UCProfile
  usecase "View transaction history" as UCHistory
  usecase "Look up tuition by MSSV" as UCLookup
  usecase "Pay full tuition" as UCPay
  usecase "Confirm payment" as UCConfirm
  usecase "Verify OTP" as UCOTP
  usecase "Receive result" as UCResult
  usecase "Send OTP email" as UCEmailOtp
  usecase "Send payment receipt" as UCEmailReceipt
}
User --> UCLogin
User --> UCProfile
User --> UCHistory
User --> UCLookup
User --> UCPay
User --> UCOTP
User --> UCResult
UCPay ..> UCConfirm : <<include>>
UCPay ..> UCOTP : <<include>>
UCConfirm ..> UCEmailOtp : <<include>>
UCPay ..> UCEmailReceipt : <<include>>
Email -- UCEmailOtp
Email -- UCEmailReceipt
@enduml
```

**Review:** Check whether a conditional successful receipt is better modeled using `<<extend>>` than unconditional `<<include>>` in the final formal diagram; don't blindly publish the initial skeleton. Actors are user and external email system, not services internal to the application.

## 3. ERD rules

- Separate service-owned databases (e.g., grouped colors/schemas) and annotate **no cross-service foreign keys**.
- Include columns/types/Pk/Fk, unique constraints (payment idempotency, debit operation), nonnegative balance, invoice state and OTP verifier lifetime.
- Relationships: Payment references owned Wallet + owned TuitionInvoice; LedgerEntry references Payment + Wallet; OTPChallenge references Payment; notification event ID is an external reference.
- Show `studentId` and `userId` as opaque cross-service identifiers, not SQL FKs into foreign DBs.
- Model one canonical invoice for the race demonstration. Whether an academic-period column exists is `D-01`.

## 4. Microservice architecture rules

Diagram at minimum:
- Browser/Web App and API Gateway.
- All separately deployed services with **distinct responsibilities**.
- Each service-owned data store.
- REST communication arrows and direction.
- OTP email external provider.
- Optional asynchronous receipt path (Payment Outbox → Relay → RabbitMQ → Notification → SMTP).
- Trust boundaries / external dependency labels where feasible.

The grading rubric explicitly allocates **1.5/10** to the diagram, rational decomposition and service/data/external communication. Diagram must be readable at projected presentation size.

## 5. Payment state diagram — review decisions first

Candidate states:

```text
PENDING_OTP --> SUCCEEDED
PENDING_OTP --> FAILED
PENDING_OTP --> EXPIRED
```

A transient request-processing state is not necessarily a separately durable state. If adding `PROCESSING`, define a recovery policy on crash. A payment state is distinct from OTP challenge state or notification delivery state.

## 6. Sequence diagram checkpoints

### OTP initiation sequence

`User -> Gateway -> Payment -> Database: create payment/OTP verifier -> Notification: send code -> SMTP -> User`.

Be explicit that sending email cannot be rolled back with a PostgreSQL transaction.

### Final settlement sequence

`User -> Gateway -> Payment Handler -> UnitOfWork BEGIN -> OTP check -> Invoice conditional PAID -> Wallet conditional debit -> Ledger + Payment result + Outbox -> COMMIT -> 200 SUCCEEDED`.

If a conditional update fails, `ROLLBACK` before exposing a failure result. The sequence must show both invoice race and wallet race being handled inside the same transaction.

### Outbox delivery sequence (if implemented)

`Committed outbox -> Relay -> broker ACK -> mark published -> Notification -> SMTP`. Include duplicate-delivery possibility and dedup.

## 7. Diagram completion checks

- [ ] Source code committed, not screenshot only.
- [ ] All symbols and relationships have a legend or clear names.
- [ ] Mandatory actor, use case, ERD and service components present.
- [ ] No incorrect request-response direction.
- [ ] Data ownership matches migrations and implementations.
- [ ] Cross-service calls are explicit; cross-DB commits are not falsely atomic.
- [ ] Diagrams exported PNG/SVG for slides/report after review (keep source).
- [ ] Each diagram can be explained in under two minutes and serves a distinct purpose.
