# Salary packages and reviewed payroll

## Normal CEO workflow

Open HRMS → CTC Management, or an employee's Salary & Payslips tab. Select the employee, amount meaning, amount and effective month. Monthly gross is the default; monthly take-home, monthly package and annual CTC are separate choices. Any custom amount is supported within the ₹30,00,000 annual approved CTC limit. Existing templates remain optional.

Preview salary breakup and Save draft work before company or employee setup is complete. Drafts have their own append-only table and cannot become payslips through the generation APIs. The draft PDF uses the existing payslip layout, a DRAFT — NOT ISSUED watermark and an explanatory footer. Pending eligibility, minimum-wage and tax assumptions are displayed. A draft estimate is not a statutory approval or an issued payment document.

When all checks are complete, preview uses the same calculation service as approved CTC and payslip generation. Approve and save salary creates an immutable salary revision. The saved package links to CTC breakup PDF and Generate payslip with the effective month selected. Company-setting changes invalidate old simple-workflow previews.

For new managed proposals, Basic starts at 50% of gross and HRA at 40% of Basic. Where necessary, the proposal adjusts Basic/HRA within gross to meet the confirmed wage floor, and explicitly identifies the adjustment for review. A genuinely insufficient gross salary or CTC budget remains blocked. Existing agreed structures are not changed. A new preview clears earlier approval confirmation, and changes to company facts require review before another managed payslip is generated.

## Company facts and government rules

The normal screen no longer asks the owner to enter tax slabs, contribution formulas or obtain a CA certificate. The application maintains versioned PF, Telangana PT and salary-tax formulas with official source links. Saving owner-confirmed company facts publishes only the application's tested FY 2025–26 / FY 2026–27 tax-rule version; custom and unsupported versions are not silently adopted.

Company payroll settings record state, work city, current/highest headcount, PF/ESI registrations and ordinary office-work status. Unknown facts can be saved. Current Aasthix conversation defaults are Telangana, six staff, PF registered and ESI not registered; these are prefilled suggestions requiring owner confirmation before persistence. Non-registration is not treated as an ESI exemption. Higher headcount or hazardous work produces a specific review item. Establishments requiring statutory-bonus review remain outside the simple final-approval shortcut.

Minimum wages depend on the role/category, area and effective dates. When an applicable published floor cannot be established, the owner can record the verified floor, category, applicable months and notification reference in the one minimum-wage check. Unknown floors do not block draft saving or indicative preview, but block final payroll approval. The application does not invent a wage floor or extend an unknown notification. Each complete company-facts version materializes dated monthly policies, including the correct PF-ceiling period. September 2026 transition and unsupported tax years remain explicit exceptions.

Employee payroll details ask for regime (new by default unless another choice is recorded), residency, age band and PF membership. The owner confirms earlier company payroll is recorded, or enters opening balances. Only reported external income, previous-employer amounts and supported deductions are included. Optional declarations remain collapsed; previously recorded declarations are retained unless explicitly changed. Actual issued payroll feeds the remaining-year tax calculation. Existing agreed benefits and historical PDFs are preserved.

## Generation, permissions and history

Generate payslip stays visible and actionable for authorised HR when a month's salary is missing, unreviewed, or already open for review. It opens/scrolls to salary review rather than making a failing generation request. When no salary applies, the latest saved draft from that month or an earlier month is prefilled as a proposal for review; future drafts are not reused and no salary is approved automatically. Approval controls remain visible with their missing-check explanation. Existing server approval, permission, preview and payroll-lock checks still govern issuance.

Salary proposals have a separate PF-contributions checkbox. Turning it off sets employee and employer PF to zero and recalculates gross/CTC for an unchanged take-home target. The choice is retained in saved drafts; approval requires matching confirmed employee membership, so a draft cannot silently override payroll coverage. PF-disabled reviewed payslips omit the zero PF deduction and identifiers. The PF/UAN visibility checkbox remains a separate presentation choice. Personal-details PDF cells wrap long designations, with Salary Month immediately below Net Pay and Gross Earnings in the left column. Existing stored PDFs remain unchanged.

The employee payslip generator and draft PDF preview have a separate PF/UAN visibility switch, enabled by default. Switching it off hides only the identifiers; PF membership, employee/employer PF amounts, gross, deductions and net pay are unchanged. The choice is saved with each issued employee snapshot, enforced in PDF rendering, saved views and missing-PDF rebuilds. Changing it invalidates a reviewed payslip preview. Older snapshots without the flag retain their existing display, and stored PDF bytes are never rewritten by changing this switch.

Older automatic salary rows are labelled as needing review rather than approved packages. From an employee profile, Preview opens an indicative draft with the existing annual CTC prefilled; the generation action opens the same review instead of calling an endpoint that must reject unreviewed payroll. The draft covers a full paid month and does not replace an approved salary. Approved/agreed payslip previews display the complete payslip, and missing day confirmation or generation errors remain visible beside the buttons. Partial-month previews return the actual payable days.

Payroll Control uses selected employees, explicit payable-day confirmation and reviewed previews. Missing attendance is not absence. Redis/BullMQ processes two employee jobs concurrently, persists success/error/PDF snapshots, retries failures and exports successful PDFs plus summary CSV. The cron route accepts a previously reviewed batch ID.

Owner/admin controls company facts; authorised salary managers handle employee details, drafts and salary approvals within their employee scope. Employees cannot read drafts, change settings or approve salaries. Existing employee access to approved own salary/payslips remains unchanged.

Approved/locked payroll requires reopening with a reason before correction and a separate checker for approval. Issued PDFs cannot be deleted; linked revisions retain previous PDF bytes. Syam's agreed-offer payments and payment adjustments continue through the existing flow. Bank payments, statutory filing and automatic Finance postings remain excluded.

## Deployment

Migrations `0114_hrms_ctc_payroll.sql`, `0115_hrms_monthly_packages.sql` and `0116_simple_payroll_setup.sql` are additive. Migration 0116 adds append-only company-facts versions, salary drafts and links between managed policies/employee facts. Existing records retain their original values and historical PDFs.

Before release, create and restore a private full backup, compare table counts and original payroll/Finance records, and apply the new migration twice in isolation. Verify pure calculations, API ownership and stale-input checks, draft watermarking/isolation, approved salary/PDF/export reconciliation, partial months and desktop/mobile flows. Web and payroll worker must use the same database and Redis and the same release commit. Keep prior artifacts and the verified backup for rollback; do not drop history tables when rolling back application code.
