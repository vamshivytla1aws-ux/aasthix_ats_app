# Saved CTC and reviewed payroll

## HR workflow

Open HRMS → CTC Management, or an employee's Salary & Payslips tab. Select the employee and effective month. Enter an annual CTC, monthly cash gross or desired monthly take-home. Preview both tax regimes, review the employer costs and employee deductions, confirm and save. The printable CTC statement is separate from an issued payslip.

Common templates are suggestions. Saving creates an employee salary version; later template edits do not change saved terms. The maximum annual CTC is ₹30,00,000, including approved individual employer costs. Minimum wages or deduction thresholds can prevent an exact desired take-home; the preview displays the difference.

Monthly entry offers three distinct choices: take-home after employee deductions, gross before employee deductions, and monthly package (CTC) including employer costs. Enter any custom amount directly; templates are optional. Migration `0115_hrms_monthly_packages.sql` adds a reusable take-home template and permits monthly CTC templates. The saved package links to Generate payslip with its effective month selected. Employee selection supports searching by name and remains available while loading. Within an employee profile, the selected name is displayed with a link to CTC Management for choosing another employee. Missing company rules show an explicit setup action and checklist. Preview explains incomplete inputs and opens the necessary setup section; it cannot approve payroll with missing rules.

## Required payroll review

The owner/admin records a dated company policy with work state, wage category, minimum wage and the wage basis to which it applies, PF/ESI contribution rules, gratuity/bonus provisions, PT bands and evidence. HR records employee coverage, age/residency, regime choice, deductions and supporting references for each financial year. Opening payroll figures must reconcile actual issued records, not an inferred salary history. Enter approved previous-employer amounts and remaining taxable bonuses separately.

Tax rule metadata is seeded for FY 2025–26 and FY 2026–27, both regimes. These versions start **unapproved**. Obtain a qualified payroll/CA review of the configured rules and benchmark results before approving real payroll. Special-rate income and unsupported years block automatic calculation. September 2026 PF transition processing requires explicitly reviewed instructions. The application does not verify the truth of HR declarations or constitute CA certification.

Professional tax is configured by state/month. Employer PF is counted once. Provisions, shared overhead and monthly take-home have separate meanings. Employee PF, ESI, PT and remaining-year TDS are calculated individually. Old-regime exemptions depend on approved facts; new-regime comparisons exclude those exemptions.

## Bulk and corrections

Payroll Control → choose month → select employees → explicitly confirm eligible and unpaid days → preview → generate reviewed PDFs. Attendance that is not recorded does not become absence. Jobs run through Redis/BullMQ with two employee jobs concurrently. Results, errors, generated PDF snapshots, a successful-PDF ZIP and summary CSV are retained. Retry failed items; changed inputs require another preview. The monthly cron accepts a previously reviewed `batchId`, not an unrestricted month/year request.

Approved or locked payroll must be reopened by the owner/admin with a reason before correction and then approved again by a separate checker. An issued PDF cannot be deleted. Corrections require a reason and retain the previous PDF, available under Previous versions. Existing agreed-offer payment adjustments remain supported, including Syam's historical records. New reviewed CTC payslips reject arbitrary take-home overrides. Backdated corrections with later issued payroll require reconciliation first.

## Deployment and verification

Apply numbered migration `0114_hrms_ctc_payroll.sql` before starting the new worker. It adds versioned templates/policies/tax facts, package and calculation snapshots, revision archives, persistent batches and payroll write/approval guards. Existing salary rows and PDFs are retained without invented historical snapshots. The shared `lib/queue/worker.ts` starts the payroll worker and requires the same `DATABASE_URL` and `REDIS_URL` as the web application.

Before release, take a private full database backup and restore it into an isolated database; compare all table counts, original payroll/PDF values and Finance records. Preserve the backup outside the deployment checkout. Validate the migration twice, calculator/integration tests, production build, type checking, lint, and desktop/mobile HR plus employee-access checks. Local browser tests in `e2e/hrms-ctc-payroll.spec.ts` deliberately refuse a non-local host and require isolated staging credentials.

Keep previous application artifacts and the verified backup for rollback. Do not reverse the additive migration by dropping payroll history. If an application rollback is needed, suspend new payroll generation until compatible code is restored. Automatic payments, statutory filing and automatic Finance postings are excluded.
