# Main WIP: monthly category spending

[FIN-121](https://linear.app/andrew-loh-homelab/issue/FIN-121/native-reports-add-monthly-category-spending-and-trends-to-main-wip)

## Goal

Use Actual’s existing **Reports → Main WIP** dashboard to answer two questions: where did spending go in one month, and how has spending in selected categories changed across months?

## Approach

- **Selected: two views using the existing Reports widget system.** Start with saved Custom Report and Spending Analysis widgets, which already appear in the dashboard’s Add Widget menu. Reuse any configuration that meets the requirements as-is. If configuration is insufficient, extend the existing report/rendering path only for the missing view, using existing filters and chart components. The trend view should show the selected categories together without making the user maintain a separate saved report for each category.
- **Not selected: a dedicated spending page.** It would give the charts predictable room, but the user would have to leave Main WIP. No new route or dashboard-specific widget type just for appearance.

## Behavior

| View                       | Controls                                                                                      | Result                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Monthly Spending Breakdown | Calendar month, defaulting to the current month; expense-category picker                      | A pie chart of positive net spending by category. Refund-only (negative net) categories appear in exact amounts, not as misleading pie slices.                                                                                             |
| Category Spending Trends   | Month range, defaulting to the latest 12 calendar months; independent expense-category picker | One stacked bar per month, with differently colored segments for the categories. Include zero-activity months and put negative net amounts below zero. The range can be shortened. Label the current month as month to date when included. |

Use existing settings to keep category choices separate. Exact amounts are available by hover, tap, or equivalent accessible interaction; there is no transaction drill-down. Make an empty category selection or no activity clear rather than silently switching to a different selection. Retain explicitly selected categories if they are later hidden. An invalid or blank month reverts to the period still displayed.

Both views show net spending by transaction date, using categorized expense activity in on-budget accounts. Exclude transfers and uncategorized entries, and count categorized split children without counting their parent again. An inflow to an expense category offsets that category’s spending in the month the inflow posts; neither receipt data nor linking the original purchase is required. Show a negative net spending amount when returns exceed purchases. Respect existing handling for incompatible currencies rather than silently combining them.

## Verification and rollout

Use a disposable budget. A $100 Groceries purchase and $25 Groceries refund in January yield $75; a $10 February Groceries refund with no purchase yields −$10. A transfer and an uncategorized purchase do not change the results. Include a split, a zero-activity month, and a second category. Verify filtering, date narrowing, exact values, and persistence after reopening the dashboard.

After validation and merge to `integration/finance-app`, update the local checkout and add both views through the UI to Andrew’s existing **Main WIP** dashboard. Leave all other widgets and dashboards unchanged. Do not edit transactions or test with live financial data. If the dashboard cannot be identified reliably, stop before editing another dashboard. Removing the two added widgets is the dashboard rollback; no ledger migration is expected.
