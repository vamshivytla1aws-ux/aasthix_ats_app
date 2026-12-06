# Finance bookkeeping release

## Data protection and activation

Migration `0112_finance_books.sql` adds the accounting tables; `0113` adds optional agreed ownership and profit shares, separately from capital commitments. Neither migration classifies historical transactions or changes their amounts. Railway serializes numbered migrations across replicas at web startup. The owner initializes bookkeeping using a verified backup reference in Finance. Initialization copies the original Finance tables into an immutable source archive and creates one classification review per original transaction. Legacy transaction writes are then disabled.

The pre-revamp and fresh cutover backups are stored privately outside the repository, under the operator's `Backups/Aasthix` folder. Both full database dumps were restored into isolated PostgreSQL databases. Verification compared all 132 original table counts, exact Finance row payloads, original identifiers and timestamps, and all five partner totals. The fresh cutover snapshot contains 291 Finance transactions and eight import batches. Temporary Railway SSH access was removed after capture.

Use **Import & Audit** to classify source records. Select the business treatment explicitly; the software does not assume every historical payment is capital. Verified linked receipts and contributions are resolved together. All reports remain provisional until the review queue is empty. Original contribution totals and year-by-year figures remain visible separately throughout reconciliation.

## Operating rules

- All API money amounts use integer paise; screen inputs use INR with two decimal places.
- Every posting is transactional, balanced, workspace scoped and protected by a retry key.
- Capital, partner loans, reimbursements, advances and ownership/profit sharing are distinct. Recorded commitments alone establish contribution obligations.
- Posted vouchers cannot be edited or deleted. Correct them with a linked reversal and replacement. Correct bill settlements through Income & Bills so document balances stay consistent.
- Invoice and bill advances can be allocated or refunded. Corrections preserve past-period outstanding balances. Settlement activity follows chronological dates.
- Bank imports require a preview. Exact repeated files are rejected; genuine repeated rows require explicit duplicate review. Match entries before reconciliation. Later changes flag the saved reconciliation for another review.
- GST and TDS are unset until Finance verifies their treatment. Tax fields and registers do not perform statutory filing.
- Finance access is initially for the owner and authorised Finance staff. Posting, period locking and restore privileges are owner controlled. Employees cannot access Finance even with an accidental permission flag.
- CSV and PDF exports contain complete selected-period records; ledger exports respect account and search filters. Long PDFs paginate.

## Verification

The integration suite exercises real PostgreSQL-compatible migrations, posting balance constraints, rollback, retries, locked periods, reversals, partial settlements, credit notes, advances, refunds, tax review, bank matching, source classification, permission denial and archive restoration. Desktop/mobile browser tests run against a separate local PostgreSQL restore with an isolated sample account and exercise actual APIs. They are enabled with `FINANCE_STAGING_SECRET`, `FINANCE_STAGING_USER_ID`, `PLAYWRIGHT_BASE_URL` and `PLAYWRIGHT_SKIP_WEBSERVER`; they refuse non-local origins.

Run `npm test`, `npm run lint`, the two import/link guards, `npm run build`, then `npx tsc --noEmit`. Run type checking after the build because Next regenerates its type files. Browser validation: `npx playwright test e2e/finance-books.spec.ts --project=desktop-chrome --project=mobile-chrome` with the isolated staging configuration.

## Cutover and rollback

Before activating production, take and restore-verify a fresh full backup, deploy the checked commit, confirm migration 0112, initialize through the owner session using that backup reference, and compare the original records and five partner totals again. Do not invent classifications, tax treatment or agreements to clear the review queue.

Keep the previous deployed commit and the verified full dump available. An application-only rollback does not re-enable legacy writes after initialization. Prefer correcting the new version while retaining all posted accounting records. A full database rollback requires a maintenance window and preservation of every record created since the cutover snapshot, including non-Finance records. Application Finance archive restore is a separate owner-controlled operation: it verifies workspace and checksum, preserves a pre-restore archive and rolls back atomically on failure. It cannot repair malformed legacy v1 date exports.
