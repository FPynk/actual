# Amazon order history validation (FIN-158)

**Go for parser development on the sampled US layout.** Release still requires replaying the finished extractor against the local reference. ZIP remains unchanged.

Four Firefox Save to PDF files covered 12 printed sheets. The local audit checked rendered glyphs with Poppler, compared PyMuPDF text with pypdf and inspected redrawn order boundaries, synthetic field positions and wrapped titles independently of the purchase buttons. The comparison ignored whitespace and header case, normalized ligatures and accounted for a hyphen variant. Preserve the readable source text in the importer.

- All 35 distinct order IDs and dates reconciled. All 33 active orders had labelled totals. Two cancellations had no total and each displayed a title. Exclude both orders.
- All 56 purchase titles had an identifiable parent. Ignore the extra sidebar “Buy it again” control. Of 16 multi-item orders, two included a row of three side-by-side titles.
- Seven orders continued across printed page breaks, carrying **ten** titles before the next header. Never carry a header into a different file.
- 33 purchase titles ended in a visible ellipsis. Preserve that truncation. The remaining 23 had no such marker, which does not guarantee a complete catalog name. No unexplained missing fields or associations remained.
- A dollar sign alone does not establish currency. Require an explicit batch choice.

## Regression and release

Share one synthetic two-page PDF and expected records between parser and browser tests. Include a wrapped, truncated title, a continuation with adjacent products, a new order and a cancellation without a total. Include a navigation control outside the orders. Reuse the input to test duplicate handling.

Before release, compare each order’s ID, date, total, cancellation outcome and ordered product text against the verified local reference. Keep original files, page text and reference records out of Git and logs. Stop on any unexplained discrepancy.
