# Database

The full definition, with constraints and comments, is in [001_schema.sql](../apps/api/migrations/001_schema.sql).

```mermaid
erDiagram
  branches ||--o{ users : employs
  branches ||--o{ sittings : hosts
  users ||--o| doctors : "is a"
  users ||--o{ sessions : "signed in with"
  doctors ||--o{ schedules : "weekly pattern"
  branches ||--o{ schedules : "held at"
  doctors ||--o{ sittings : sits
  sittings ||--o{ appointments : "has serials"
  patients |o--o{ appointments : books
  appointments ||--o| visits : "notes from"
  appointments ||--o| invoices : "billed by"
  patients ||--o{ invoices : owes
  invoices ||--|{ invoice_items : lists
  invoices ||--o{ payments : "paid or refunded by"
  invoices ||--o{ approvals : "discount or refund"
  patients ||--o{ samples : gives
  tests ||--o{ samples : "kind of"
  tests ||--|{ analytes : measures
  invoices ||--o{ samples : "charged on"
  samples ||--o{ results : "every revision"
  analytes ||--o{ results : "value of"
  samples ||--o{ report_shares : "24 hour links"

  patients {
    string code UK "one number for every branch"
    string phone "unique together with name_key"
    string name_key
    int version "guards against lost edits"
  }
  sittings {
    datetime starts_at
    datetime leaves_at "set when the doctor leaves early"
    enum status "scheduled, cancelled"
  }
  appointments {
    int serial
    enum status "held, booked, waiting, stepped_out, with_doctor, done, no_show, cancelled"
    int live "NULL once cancelled, part of two unique keys"
    datetime hold_expires_at
  }
  invoices {
    int total
    int discount
    int paid "CHECK money_adds_up"
    int refunded
  }
  payments {
    enum kind "payment, refund"
    string request_key UK "same request is recorded once"
  }
  samples {
    enum status "ordered, collected, testing, review, released"
    int revision
    int tested_by "can't be released_by"
    int version
  }
  results {
    int sample_id PK
    int revision PK
    int analyte_id PK
    decimal value
  }
```

Three tables stand apart on purpose:

- `otp_codes` holds one hashed sign-in code per phone.
- `messages` is the outbox for texts. A text is written in the same transaction as the change it is about.
- `audit_log` stores the actor's name and role as they were, so the record still reads correctly after staff change.
