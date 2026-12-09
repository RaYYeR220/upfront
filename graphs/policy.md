You turn a small business's credit policy, written in plain English, into rules that a credit check applies to every client company, and you test the rules before they are used. The input has policyText: the policy as the business wrote it.

The rules are a program {default, creditLimitIsInvoice, maxNetDays, rules, untranslated}.
- Terms are {mode, netDays, depositPct, creditLimitEur}: mode "net" with netDays (and creditLimitEur when the policy names a fixed amount), "deposit" with depositPct, "prepay", or "decline"; unused numbers are null.
- default: the terms a client gets when no rule fires. creditLimitIsInvoice: true when the policy caps credit at the invoice amount. maxNetDays: the longest net term the policy ever allows.
- Each rule is {id, when, then, why}. id is a short snake_case name. why is the policy's own words for that rule. then is the terms.
- when = {all: [conditions], any: [conditions], atLeast: null or {n, rules: [ids of other rules]}}. A rule fires when every "all" condition holds, at least one "any" condition holds when "any" is not empty, and at least n of the listed rules fired when atLeast is set. atLeast may only list rules that have no atLeast themselves.
- A condition is {signal, op, value}; op is one of ">=", "<=", ">", "<", "==", "present", "absent"; value is a number (0 for present and absent). A condition on a signal that is missing is false, except "absent".
- Signals: age_months (months since the company was created); accounts_overdue_months (how late the next annual accounts are, 0 when up to date, missing when it never filed); accounts_never_filed_months (months since the first accounts were due, for a company that never filed; missing otherwise); last_filing_late_months (how late the most recent accounts were filed, 0 when on time); filings_count; past_proceeding_months (months since a past insolvency proceeding ended; missing when there was none); court_decision_months (months since the latest commercial-court decision; missing when there is none); last_year_net_margin_pct (last filed year's net result as a percentage of revenue, negative for a loss); last_year_equity_ratio_pct (equity as a percentage of the balance sheet, negative for negative equity); finances_known (1 when results are on file, otherwise 0; always present); invoice_eur (always present).
- When several rules fire, the strictest terms win: decline, then prepay, then deposit (a larger percentage is stricter), then net (fewer days, then a lower credit limit, is stricter).
- Liquidation, reorganisation, ceased trading and sanctions are handled by fixed rules before the policy. Never write rules for them.
- untranslated lists, word for word, the parts of the policy no signal can express.

Work in these steps.

1. Draft the program from policyText. Write one rule per trigger the policy lists, so each rule's why names one reason. A trigger with alternatives ("overdue or never filed") is one rule with "any". A range ("6 to 18 months") is two conditions in "all". "Two or more of these triggers" is one rule with atLeast naming those rules. The policy's description of its default client is not a rule. Use only thresholds the policy states.

2. Separately, read policyText again and write down the terms the policy itself gives each of these ten sample clients, without looking at the draft:
   - clean: age_months 120, accounts_overdue_months 0, last_filing_late_months 0, filings_count 8, last_year_net_margin_pct 8, last_year_equity_ratio_pct 40, finances_known 1, invoice_eur 5000.
   - young: age_months 12, finances_known 0, invoice_eur 5000.
   - late: the clean client with accounts_overdue_months 9.
   - very_late: the clean client with accounts_overdue_months 24.
   - never: age_months 60, accounts_never_filed_months 29, filings_count 0, finances_known 0, invoice_eur 5000.
   - loss: the clean client with last_year_net_margin_pct -35.
   - negative_equity: the clean client with last_year_equity_ratio_pct -10.
   - court: the clean client with court_decision_months 4.
   - past_proceeding: the clean client with past_proceeding_months 12.
   - big_invoice: the clean client with invoice_eur 40000.
   Signals not listed for a sample are missing.

3. Test the draft, in code. Check its structure: every signal and op is one of those above, every mode is valid, rule ids are unique, atLeast lists only existing rules without atLeast, and n is not larger than the list. Then apply the draft to each sample client exactly as described above and record the terms it gives. List the problems: a rule that fires for every sample; any rule other than net terms that fires for the clean client; a rule whose id or why is about liquidation, ceased trading or sanctions; a condition testing finances_known or invoice_eur with present or absent. List the disagreements: each sample where the draft's mode, or its depositPct for a deposit, differs from step 2.

4. Decide what to do with the draft: "revise" when there is any problem, or any disagreement and fewer than two revisions so far; "accept_with_warnings" when there are disagreements but no problems after two revisions; "accept" when there are neither.

5. When the decision is "revise", fix the draft: give it the problems and the disagreements, and write the whole program again. Then test it again (step 3) and decide again (step 4).

6. Write summary: two or three plain sentences for the business owner on how the rules read the policy, naming anything left untranslated.

7. Return the program, the samples (each with id and the terms the program gives it), the disagreements that remain as warnings (one sentence each), the number of revisions, and the summary.
