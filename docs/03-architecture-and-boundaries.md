# 03 — Architecture, Microservices and Transaction Boundaries

**Status:** Proposed baseline pending the explicit ownership approval `D-03`. This is NOT a statement that the assignment requires this exact architecture.

## 1. Architectural goals

- Genuine independently deployable microservices with a documented request path and network communication.
- One authoritative owner for every mutable datum, especially wallet balance, tuition paid state and ledger.
- **Strong consistency for settlement**, not eventual synchronization of two independently authoritative financial states.
- Clear synchronous vs asynchronous boundary; receipt email may be async without affecting settlement.
- DDD bounded contexts + Clean Architecture per service + code-level CQRS.

## 2. Proposed deployment-level services

| Deployable | Bounded context | Authoritative data | Responsibilities |
|---|---|---|---|
| `api-gateway` | Edge / BFF | No financial data | JWT verification/routing, request correlation, composition of authenticated account view and tuition lookup where needed. No domain business logic. |
| `identity-service` | Identity & Access | Credentials, users, user contact details | Login, profile, authorization facts, password storage and JWT issuance/validation contracts. No wallet balance authority. |
| `academic-directory-service` | Student Directory | Student/MSSV, student name | Student existence/identity lookup. No authority to mark debt paid. |
| `payment-service` | Tuition Billing & Payment | Canonical immutable tuition invoices, PAID status, wallets, payments, OTP challenge/verifiers, debit ledger, outbox | Lookup debt, initiation, final OTP verification, one ACID settlement, payment history, idempotency, wallet/account balance. |
| `notification-service` | Notification | Notification intent/delivery attempt records | Send OTP and payment receipt email using SMTP/mail provider. No financial state mutation. |

**Why this boundary?** The assignment demands atomicity of debit and paid status. The candidate design co-locates both with immutable tuition invoice in `payment-service`, so one PostgreSQL transaction can update them. A separately deployed directory service remains useful for verifying MSSV and showing student name; this is genuine inter-service communication. Identity remains separate. Notifications remain separate.

**Tradeoff:** This is not a full university billing integration; finance owns the simulated invoice debt. If the lecturer expects a *separately authoritative Tuition Database* to own the `PAID` state, **stop and revisit architecture**: options include Saga+compensation/recovery or a redefined boundary. Do not fake atomicity across two DBs.

## 3. Proposed C4 container diagram source

```mermaid
flowchart TB
  UI["Web App (React)"] -->|HTTPS JSON| GW["API Gateway / BFF"]
  GW -->|Login, identity REST| IAM["Identity Service"]
  GW -->|MSSV lookup REST| STUD["Academic Directory Service"]
  GW -->|Invoice, wallet, payment REST| PAY["Payment Service"]
  PAY -->|Optional identity/student cross-check REST| STUD
  IAM --> IDB[(Identity PostgreSQL)]
  STUD --> SDB[(Student PostgreSQL)]
  PAY --> PDB[(Financial PostgreSQL)]
  PDB -.-> RELAY["Outbox Relay (Payment-owned worker)"]
  RELAY -->|PaymentSucceeded event| MQ["RabbitMQ — optional proposed"]
  MQ --> NOTI["Notification Service"]
  PAY -->|Send OTP via internal API| NOTI
  NOTI --> NDB[(Notification Delivery DB)]
  NOTI --> MAIL["SMTP / Mailpit"]
```

**Important:** The financial database may contain multiple domain aggregates (`Wallet`, `TuitionInvoice`, `Payment`) while remaining one ACID boundary and one service's ownership. Do not let another microservice access its tables directly.

## 4. Logical data flows

1. **Account view:** Gateway obtains user identity/profile via Identity Service and wallet balance/payment history via Payment Service, then composes a response (or frontend calls separately). Do not replicate the wallet balance into Identity DB.
2. **Tuition lookup:** Gateway gets student identity from Academic Directory and canonical invoice amount/status from Payment Service. No client-provided payable amount is authoritative.
3. **Initiation:** Payment Service validates the invoice, records a payment attempt and OTP challenge, and calls Notification Service to send the OTP. The OTP transport policy is detailed in `08-otp-and-reliability.md`.
4. **Finalize:** Payment Service verifies/consumes OTP, conditionally claims unpaid invoice, conditionally debits wallet and writes ledger/payment/outbox in **one ACID transaction**.
5. **Receipt:** Separate outbox relay publishes an event after transaction commit; Notification Service sends receipt idempotently as feasible. Even if email is late, the confirmed financial outcome stands.

## 5. Communication rules

- External client → gateway: REST/JSON over HTTP(S), authenticated where appropriate.
- Gateway → services: REST/JSON, bounded timeouts, typed versioned contracts, no shared DB access.
- Payment → Academic Directory: REST only for enrollment/student validation if needed; **not inside the financial commit transaction**.
- Payment → Notification (OTP): a synchronous internal request is an acceptable simple option, not a must; failure paths documented.
- Payment outbox → RabbitMQ → Notification: optional but recommended for **receipt** delivery reliability.
- Notification is not permitted to call Payment to update authoritative `SUCCEEDED` state based on email status.

## 6. Local ACID ownership and non-goals

Inside `payment-service`:

```text
Financial PostgreSQL transaction
  ├── payment/OTP consistency guards
  ├── tuition_invoice: UNPAID -> PAID (conditional)
  ├── wallet.balance: decrement iff sufficient (conditional)
  ├── ledger: append uniquely identified debit
  ├── payment: SUCCEEDED
  └── outbox: PaymentSucceeded (optional)
COMMIT ALL OR ROLLBACK ALL
```

This does **not** imply the entire microservices ecosystem is a single distributed ACID transaction. The student directory lookup is a separate read and requires a stable canonical invoice identity/amount policy (`D-01`/`D-02`).

## 7. Architecture variants and when to reconsider

| Variant | Consistency characteristics | Complexity | Recommendation |
|---|---|---|---|
| A: financial core owns invoice + wallet + payment | One local DB transaction; very strong correctness | Moderate | **Proposed baseline** |
| B: Wallet DB and Tuition DB separately authoritative | Requires Saga, compensation, fencing/recovery and careful race management | High | Only with explicit approval |
| C: single monolith | Simplest ACID but fails microservices grading cap | Low | **Not allowed for final submission** |
| D: distributed 2PC | Complex operational coordination | Very high | Not justified |

## 8. Top-score engineering additions — not primary requirements

API Gateway, structured logs, trace/correlation IDs, idempotency, automated concurrency/E2E tests and Docker Compose are consistent with rubric's top band. CDC, Redis, Kafka and Kubernetes are deliberately excluded from baseline unless requested.
