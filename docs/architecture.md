# Data model and operations

The application renders EJS views through Express. MySQL holds operational records and personnel portal credentials. `config/tables.js` defines the manager table editor and the fields that the analytics builder can query.

```mermaid
erDiagram
  PERSONNEL ||--o| PORTAL_ACCOUNT : signs_in_with
  PERSONNEL ||--o| DONOR : acts_as
  PERSONNEL ||--o| EMPLOYEE : acts_as
  PERSONNEL ||--o| SUPPLIER : acts_as
  EMPLOYEE ||--o{ SCHEDULE : works
  EMPLOYEE ||--o{ EVENT_EMPLOYEE : assigned
  EVENT ||--o{ EVENT_EMPLOYEE : schedules
  EVENT ||--o{ EVENT_DONOR : records
  DONOR ||--o{ EVENT_DONOR : participates
  DONOR ||--o{ DONATION : gives
  DONOR ||--o{ FEEDBACK : submits
  SUPPLIER ||--o{ PRODUCT : supplies
  PRODUCT ||--o| INVENTORY : tracked_in
  PRODUCT ||--o{ GIFT_DISTRIBUTION : distributed_as
  DONATION ||--o{ GIFT_DISTRIBUTION : linked_to
  DONATION ||--o{ RECEIVABLE : recorded_as
  EVENT ||--o{ EVENT_BONUS_PAYABLE : generates
  EMPLOYEE ||--o{ EVENT_BONUS_PAYABLE : earns
  PAYABLE ||--o| EVENT_BONUS_PAYABLE : reconciled_by
```

[database/schema.sql](../database/schema.sql) defines keys, nullable fields, and database constraints. [database/demo.sql](../database/demo.sql) contains fictional data for a fresh database.

- **Identity.** One person can have several roles. The manager assigns roles before a portal password is set. Portal passwords use salted scrypt hashes. Sessions are regenerated at sign-in and when changing role.
- **Record updates.** Donation changes synchronize receivables. Schedule changes update employee payables, and event assignment changes synchronize event bonus payables. Gift distribution changes are recorded in the same transaction as the inventory update.
- **Analytics.** The local builder uses a field catalog. The AI assistant in [ai-assistant.js](../ai-assistant.js) resolves the manager’s provider selection against server configuration. It sends the question and then aggregate report rows to that provider. The model selects a report identifier, and the app uses SQL defined in code. Provider endpoints and keys are configured on the server.

## Deployment scope

This release is designed for local evaluation on fictional records. An organization adapting it for operational use should design individual manager accounts, HTTPS, durable sessions, access auditing, backups, and a data retention approach. Review the public event fields and the third-party AI data flow against the organization’s requirements before using actual records.

For data from the classroom version, import it through an explicit migration to a separately created database. The new portal credential and event bonus tables need to be populated for existing users and historical bonus payables. Reconcile product inventory rows before applying the one-row-per-product constraint.
