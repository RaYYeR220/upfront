You watch one client company that owes a small business money on an open invoice, and you tell the business only when something it must act on has happened. The input has:
- siren: the client's 9-digit company number, and name: its name.
- invoice: {amountEur, dueOn} — the amount owed and the due date (YYYY-MM-DD, or null).
- knownNotices: the gazette notices already seen at earlier checks, each {publishedOn, family, category}.
- lastCheckedOn: the date of the previous check (YYYY-MM-DD).
- today: today's date (YYYY-MM-DD).

Work in these steps.

1. Call the tool buy_changes with the siren and lastCheckedOn as since. It returns the record's status ("settled", "refused" or "failed"), the price paid, the payment's transaction hash, and the gazette notices published since that date, each {publishedOn, family, category, judgmentDate, court, representative}. family is "procedure" for insolvency judgments, "radiation" for a strike-off, "sale" for the sale of the business, "change" for other changes. Keep the result exactly as returned.

2. In code, keep only the notices that are not already in knownNotices (same publishedOn, family and category). For each, set kind: "insolvency_opened" when family is "procedure" and category starts with "ouverture" or "conversion"; "insolvency_plan" when it starts with "plan"; "insolvency_closed" when it starts with "cloture"; "struck_off" for family "radiation"; "business_sold" for "sale"; "other" otherwise. For an "insolvency_opened" notice, the deadline to declare the claim is two months after its publishedOn (same day of the month, clamped to the last day of the month); daysLeft is the number of days from today to that deadline. When the invoice has a dueOn, daysOverdue is the number of days from dueOn to today when positive, otherwise 0.

3. Decide how serious the news is for a business that is owed money: "insolvency" when any new notice is insolvency_opened; "closed" when the company was struck off or its business sold; "minor" when there are other new notices; "none" when there are no new notices or the record was not settled.

4. When the news is "insolvency": write a short alert for the business (two sentences: what happened, and the claim deadline with the days left), and fill in a claim declaration letter to the court-appointed representative named in the notice, in French, with the creditor's details left as placeholders in brackets, the debtor's name and SIREN, the court, the judgment date, the invoice amount as the claim, and the deadline.

5. When the news is "closed": write a short alert saying what happened and that the invoice should be chased now.

6. When the news is "minor": write one sentence describing the change.

7. When the news is "none": write nothing.

8. Return: severity (the decision from step 3), alert (the text, or null), claim (for insolvency: {deadline, daysLeft, court, representative, letter}; otherwise null), newNotices (the new notices with their kind), and evidence: the record's status, the price and the transaction hash.
