import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { AmazonReviewRow } from './amazon-matcher';
import { AmazonMatchReview } from './AmazonMatchReview';

const kitchen = {
  orderId: 'order-kitchen',
  products: ['Kitchen spatulas with their full original product name'],
  amount: 5311,
  date: '2026-12-01',
  kind: 'purchase',
} as const;
const charger = {
  orderId: 'order-charger',
  products: ['USB-C charging cable'],
  amount: 1899,
  date: '2026-11-30',
  kind: 'purchase',
} as const;

const rows: AmazonReviewRow[] = [
  {
    id: 'kitchen',
    date: '2026-12-01',
    payee: 'Amazon Kitchen',
    account: 'Visa',
    amount: -5311,
    currency: 'USD',
    status: 'matched',
    options: [kitchen],
  },
  {
    id: 'charger',
    date: '2026-11-30',
    payee: 'Amazon Charger',
    account: 'Visa',
    amount: -1899,
    currency: 'USD',
    status: 'matched',
    options: [charger],
  },
  {
    id: 'conflict',
    date: '2026-11-29',
    payee: 'Amazon Conflict',
    account: 'Visa',
    amount: -1899,
    currency: 'USD',
    status: 'needs-review',
    options: [
      charger,
      { ...charger, orderId: 'other-order', products: ['Travel adapter'] },
    ],
  },
  {
    id: 'unmatched',
    date: '2026-11-28',
    payee: 'Amazon Unmatched',
    account: 'Visa',
    amount: -900,
    currency: 'USD',
    status: 'unmatched',
    options: [],
  },
  {
    id: 'attached',
    date: '2026-11-27',
    payee: 'Amazon Attached',
    account: 'Visa',
    amount: -1899,
    currency: 'USD',
    status: 'previously-attached',
    options: [],
  },
];

test('builds a structured PDF selection preserving multiple page breaks without sending the file', async () => {
  const user = userEvent.setup();
  const onAttachSelected = vi.fn();
  const snapshot = {
    id: 'kitchen',
    account: 'checking',
    date: '2026-12-01',
    amount: -5311,
    payee: 'amazon',
    payeeName: 'Amazon',
    notes: 'personal',
  };
  render(
    <AmazonMatchReview
      source="pdf"
      onAttachSelected={onAttachSelected}
      rows={[
        {
          ...rows[0],
          snapshot,
          options: [
            {
              ...kitchen,
              orderId: '111-1111111-1111111',
              currency: 'USD',
              products: [
                'First',
                'Before 1',
                'After 1',
                'Middle',
                'Before 2',
                'After 2',
                'Last',
              ],
              hasUnsegmentedProductText: true,
            },
          ],
        },
      ]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Attach selected (1)' }));
  expect(onAttachSelected).toHaveBeenCalledWith({
    selectedIds: ['kitchen'],
    hiddenCount: 0,
    entries: [
      {
        snapshot,
        replace: false,
        details: {
          kind: 'purchase',
          source: 'pdf',
          orderId: '111-1111111-1111111',
          amount: 5311,
          date: '2026-12-01',
          currency: 'USD',
          productText: [
            'First',
            'Before 1',
            'After 1',
            'Middle',
            'Before 2',
            'After 2',
            'Last',
          ],
        },
      },
    ],
  });
});

test('shows PDF order text in source order and formats Actual amounts for yen', () => {
  render(
    <AmazonMatchReview
      rows={[
        {
          ...rows[0],
          amount: -500000,
          currency: 'JPY',
          options: [
            {
              ...kitchen,
              amount: 500000,
              products: [
                'First item',
                'Page one text',
                'Page two text',
                'Last item',
              ],
              hasUnsegmentedProductText: true,
            },
          ],
        },
      ]}
    />,
  );
  expect(screen.getByText(/5,000/)).toBeInTheDocument();
  const list = screen.getByText('First item').parentElement;
  expect(list).toHaveTextContent(
    /First item.*Page one text.*Page two text.*Last item/,
  );
  expect(list).toHaveTextContent('item boundaries may be unclear');
});

test('finds a page-break fragment in both review and manual order search', async () => {
  const user = userEvent.setup();
  const option = {
    ...kitchen,
    products: ['First item', 'Distinct continuation'],
    hasUnsegmentedProductText: true,
  };
  render(
    <AmazonMatchReview
      source="pdf"
      rows={[{ ...rows[0], options: [option], manualOptions: [option] }]}
    />,
  );
  await user.type(
    screen.getByRole('searchbox', { name: 'Search Amazon match results' }),
    'Distinct continuation',
  );
  expect(screen.getByText('Distinct continuation')).toBeInTheDocument();
  await user.clear(
    screen.getByRole('searchbox', { name: 'Search Amazon match results' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.type(
    screen.getByRole('searchbox', { name: 'Search imported Amazon orders' }),
    'Distinct continuation',
  );
  expect(screen.getAllByText('Distinct continuation').length).toBeGreaterThan(
    0,
  );
});

test('retains deselections and counts hidden selected rows across search and tabs', async () => {
  const user = userEvent.setup();
  const onSelectionChange = vi.fn();
  render(
    <AmazonMatchReview rows={rows} onSelectionChange={onSelectionChange} />,
  );

  expect(screen.getByRole('button', { name: 'Matched 2' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['kitchen', 'charger'],
    hiddenCount: 0,
  });

  const search = screen.getByRole('searchbox');
  await user.type(search, 'spatulas');
  expect(screen.getByRole('status')).toHaveTextContent('1 selected here');
  expect(screen.getByRole('status')).toHaveTextContent('1 hidden by filters');
  await user.click(screen.getByRole('checkbox'));
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['charger'],
    hiddenCount: 1,
  });

  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  expect(
    screen.getByText('No transactions match your search.'),
  ).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('1 hidden by filters');
  await user.clear(search);
  await user.click(screen.getByRole('button', { name: 'All 5' }));
  expect(
    screen.getByRole('checkbox', { name: /Amazon Kitchen/ }),
  ).not.toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: /Amazon Charger/ }),
  ).toBeChecked();
});

test('warns and prevents confirming more than 1,000 selected transactions', async () => {
  const user = userEvent.setup();
  const manyRows = Array.from({ length: 1001 }, (_, index) => ({
    ...rows[0],
    id: `transaction-${index}`,
    options: [{ ...kitchen, orderId: `order-${index}` }],
  }));
  render(<AmazonMatchReview rows={manyRows} onAttachSelected={vi.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Select 1,000 or fewer');
  expect(
    screen.getByRole('button', { name: 'Attach selected (1001)' }),
  ).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Deselect all' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('previews PDF selection counts including rows hidden by search without attaching', async () => {
  const user = userEvent.setup();
  const onPreviewSelected = vi.fn();
  render(
    <AmazonMatchReview rows={rows} onPreviewSelected={onPreviewSelected} />,
  );
  await user.type(screen.getByRole('searchbox'), 'spatulas');
  await user.click(screen.getByRole('button', { name: 'Review selected (2)' }));
  expect(onPreviewSelected).toHaveBeenCalledWith({
    selectedIds: ['kitchen', 'charger'],
    hiddenCount: 1,
  });
});

test('stages a PDF replacement for review without enabling attachment saving', async () => {
  const user = userEvent.setup();
  const onPreviewSelected = vi.fn();
  const attached = {
    ...rows[4],
    options: [charger],
    attachment: {
      status: 'different' as const,
      current: 'Existing PDF text',
      proposed: 'Updated PDF text',
      option: charger,
    },
  };
  render(
    <AmazonMatchReview
      rows={[attached]}
      onPreviewSelected={onPreviewSelected}
    />,
  );
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Compare Amazon details' }),
  );
  expect(screen.getByText('Existing PDF text')).toBeInTheDocument();
  expect(screen.getByText('Updated PDF text')).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  await user.click(screen.getByRole('button', { name: 'Review selected (1)' }));
  expect(onPreviewSelected).toHaveBeenCalledWith({
    selectedIds: ['attached'],
    hiddenCount: 0,
  });
  expect(
    screen.queryByRole('button', { name: /Attach selected/ }),
  ).not.toBeInTheDocument();
});

test('never offers selection for conflicts, unmatched, or previously attached rows', async () => {
  const user = userEvent.setup();
  render(<AmazonMatchReview rows={rows} />);
  await user.click(screen.getByRole('button', { name: 'All 5' }));

  for (const payee of [
    'Amazon Conflict',
    'Amazon Unmatched',
    'Amazon Attached',
  ]) {
    expect(
      within(screen.getByRole('row', { name: new RegExp(payee) })).queryByRole(
        'checkbox',
      ),
    ).not.toBeInTheDocument();
  }
  expect(
    screen.getByRole('row', { name: /Amazon Attached/ }),
  ).toHaveTextContent('Transaction notes already contain Amazon details.');
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  expect(screen.getByText('Travel adapter')).toBeInTheDocument();
  expect(
    screen
      .getAllByRole('radio')
      .every(option => !(option as HTMLInputElement).checked),
  ).toBe(true);
  expect(
    screen.getByRole('button', { name: 'Attach selected (2)' }),
  ).toBeDisabled();
});

test('counts 273 selections hidden by a search in a 285-match review', async () => {
  const user = userEvent.setup();
  const sample = rows[0];
  render(
    <AmazonMatchReview
      rows={Array.from({ length: 285 }, (_, index) => ({
        ...sample,
        id: 'sample-' + index,
        payee: index < 12 ? 'Amazon test kitchen' : 'Amazon test other',
      }))}
    />,
  );

  await user.type(screen.getByRole('searchbox'), 'test kitchen');
  expect(screen.getAllByRole('checkbox')).toHaveLength(12);
  await user.click(screen.getAllByRole('checkbox')[0]);
  expect(screen.getByRole('status')).toHaveTextContent(
    '284 selected · 11 selected here · 273 hidden by filters',
  );
});

test('labels refund products as original order items, not as refunded items', async () => {
  const user = userEvent.setup();
  render(
    <AmazonMatchReview
      rows={[
        {
          ...rows[0],
          amount: 500,
          options: [{ ...charger, amount: 500, kind: 'refund' }],
        },
      ]}
    />,
  );
  expect(screen.getByText('Refund · Original order items')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'View refund details' }));
  expect(screen.getByText('Original order items')).toBeInTheDocument();
});

test('explains when a refund is already attached elsewhere', async () => {
  const user = userEvent.setup();
  render(
    <AmazonMatchReview
      rows={[{ ...rows[3], amount: 500, reason: 'already-attached-refund' }]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  expect(
    screen.getByText('This refund is already attached to another transaction.'),
  ).toBeInTheDocument();
});

test('explains when ZIP refund matching is unavailable for a currency', async () => {
  const user = userEvent.setup();
  render(
    <AmazonMatchReview
      rows={[
        {
          ...rows[3],
          amount: 500000,
          currency: 'JPY',
          reason: 'unsupported-refund-currency',
        },
      ]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  expect(
    screen.getByText('Refund matching is unavailable for this currency.'),
  ).toBeInTheDocument();
});

test('passes the entire selection only on an enabled attach press', async () => {
  const user = userEvent.setup();
  const onAttachSelected = vi.fn();
  render(<AmazonMatchReview rows={rows} onAttachSelected={onAttachSelected} />);

  await user.type(screen.getByRole('searchbox'), 'order-kitchen');
  expect(onAttachSelected).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Attach selected (2)' }));
  expect(onAttachSelected).toHaveBeenCalledExactlyOnceWith({
    selectedIds: ['kitchen', 'charger'],
    hiddenCount: 1,
    entries: [],
  });
  await user.click(screen.getByRole('button', { name: 'Deselect all' }));
  expect(
    screen.getByRole('button', { name: 'Attach selected (0)' }),
  ).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Select all' }));
  expect(
    screen.getByRole('button', { name: 'Attach selected (2)' }),
  ).toBeEnabled();
  expect(screen.getByRole('status')).toHaveTextContent('1 hidden by filters');
  expect(onAttachSelected).toHaveBeenCalledTimes(1);
});

test('sorts dates without changing selected rows or expanded details', async () => {
  const user = userEvent.setup();
  render(<AmazonMatchReview rows={rows} />);
  const dateHeader = screen.getByRole('columnheader', { name: /Date/ });
  expect(dateHeader).toHaveAttribute('aria-sort', 'descending');
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Amazon Kitchen');
  await user.click(
    within(screen.getAllByRole('row')[1]).getByRole('button', {
      name: 'View order details',
    }),
  );
  await user.click(within(dateHeader).getByRole('button'));
  expect(dateHeader).toHaveAttribute('aria-sort', 'ascending');
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Amazon Charger');
  const kitchenRow = screen.getByRole('row', { name: /Amazon Kitchen/ });
  expect(kitchenRow).toHaveTextContent(
    'Kitchen spatulas with their full original product name',
  );
  expect(
    within(kitchenRow).getByRole('button', { name: 'Hide details' }),
  ).toBeInTheDocument();
  expect(within(kitchenRow).getByRole('checkbox')).toBeChecked();
});

test('shows the full amount for a currency without fractional minor units', async () => {
  const user = userEvent.setup();
  render(
    <AmazonMatchReview
      rows={[
        {
          id: 'yen',
          date: '2026-11-30',
          payee: 'Amazon Japan',
          account: 'Visa',
          amount: -189900,
          currency: 'JPY',
          status: 'matched',
          options: [charger],
        },
      ]}
    />,
  );
  await user.type(screen.getByRole('searchbox'), '1899');
  const yenRow = screen.getByRole('row', { name: /Amazon Japan/ });
  expect(
    within(yenRow).getByRole('cell', { name: /^-¥1,899$/ }),
  ).toBeInTheDocument();
});

test('resolves a conflict without assigning an already selected order twice', async () => {
  const user = userEvent.setup();
  const onSelectionChange = vi.fn();
  render(
    <AmazonMatchReview rows={rows} onSelectionChange={onSelectionChange} />,
  );
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  const options = screen.getAllByRole('radio');
  expect(options[0]).toBeDisabled();
  expect(options[1]).not.toBeChecked();
  await user.click(options[1]);
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['kitchen', 'charger', 'conflict'],
    hiddenCount: 2,
  });
  await user.click(screen.getByRole('button', { name: 'Matched 2' }));
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  expect(screen.getAllByRole('radio')[1]).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Leave unmatched' }));
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['kitchen', 'charger'],
    hiddenCount: 2,
  });
});

test('requires explicit approval for a manual amount mismatch and preserves the prior choice on cancel', async () => {
  const user = userEvent.setup();
  const onSelectionChange = vi.fn();
  const manual = {
    ...rows[3],
    manualOptions: [
      { ...kitchen, amount: 900 },
      { ...charger, orderId: 'different' },
    ],
  };
  render(
    <AmazonMatchReview rows={[manual]} onSelectionChange={onSelectionChange} />,
  );
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.click(screen.getAllByRole('button', { name: 'Select' })[0]);
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['unmatched'],
    hiddenCount: 0,
  });
  await user.click(screen.getAllByRole('button', { name: 'Select' })[1]);
  expect(screen.getByRole('dialog')).toHaveTextContent('Difference: $9.99');
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
  );
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['unmatched'],
    hiddenCount: 0,
  });
  await user.click(screen.getAllByRole('button', { name: 'Select' })[1]);
  await user.click(
    screen.getByRole('button', { name: 'Use this order anyway' }),
  );
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['unmatched'],
    hiddenCount: 0,
  });
});

test('binds PDF mismatch approval to the selected transaction and order', async () => {
  const user = userEvent.setup();
  const onAttachSelected = vi.fn();
  const snapshot = {
    id: 'unmatched',
    account: 'checking',
    date: '2026-11-28',
    amount: -900,
    payee: 'amazon',
    payeeName: 'Amazon',
    notes: null,
  };
  const option = {
    ...charger,
    orderId: '111-1111111-1111111',
    currency: 'USD',
  };
  render(
    <AmazonMatchReview
      source="pdf"
      onAttachSelected={onAttachSelected}
      rows={[{ ...rows[3], snapshot, manualOptions: [option] }]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.click(screen.getByRole('button', { name: 'Select' }));
  await user.click(
    screen.getByRole('button', { name: 'Use this order anyway' }),
  );
  await user.click(screen.getByRole('button', { name: 'Attach selected (1)' }));
  expect(
    onAttachSelected.mock.calls[0][0].entries[0].details.mismatchApproval,
  ).toEqual({
    transactionId: 'unmatched',
    orderId: option.orderId,
    bankAmount: 900,
    orderAmount: 1899,
    currency: 'USD',
  });
});

test('allows a matched purchase to be corrected using another imported order', async () => {
  const user = userEvent.setup();
  const onSelectionChange = vi.fn();
  const row = { ...rows[0], manualOptions: [kitchen, charger] };
  render(
    <AmazonMatchReview rows={[row]} onSelectionChange={onSelectionChange} />,
  );

  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.type(
    screen.getByRole('searchbox', { name: 'Search imported Amazon orders' }),
    'order-charger',
  );
  await user.click(screen.getByRole('button', { name: 'Select' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Difference: $34.12');
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
  );
  expect(onSelectionChange).toHaveBeenLastCalledWith({
    selectedIds: ['kitchen'],
    hiddenCount: 0,
  });
  await user.click(screen.getByRole('button', { name: 'Select' }));
  await user.click(
    screen.getByRole('button', { name: 'Use this order anyway' }),
  );
  expect(screen.getByText('Selected: order-charger')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Hide choices' }));
  expect(screen.getByText('USB-C charging cable')).toBeInTheDocument();
  expect(screen.queryByText(/Kitchen spatulas/)).not.toBeInTheDocument();
  await user.type(
    screen.getByRole('searchbox', { name: 'Search Amazon match results' }),
    'order-charger',
  );
  expect(screen.getByText('Selected: order-charger')).toBeInTheDocument();
});

test('does not offer order search for a matched row without an order pool', () => {
  render(<AmazonMatchReview rows={[rows[0]]} />);
  expect(
    screen.queryByRole('button', { name: 'Search Amazon orders' }),
  ).not.toBeInTheDocument();
});

test('allows a conflicted purchase to search beyond suggested orders', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[2],
    manualOptions: [{ ...kitchen, orderId: 'alternate-order', amount: 1899 }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  await user.click(
    screen.getByRole('button', { name: 'Search all Amazon orders' }),
  );
  await user.type(
    screen.getByRole('searchbox', { name: 'Search imported Amazon orders' }),
    'alternate-order',
  );
  await user.click(
    screen.getByRole('button', { name: 'Show suggested options' }),
  );
  expect(screen.getByText('Order order-charger')).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Search all Amazon orders' }),
  );
  await user.click(screen.getByRole('button', { name: 'Select' }));
  expect(screen.getByText('Selected: alternate-order')).toBeInTheDocument();
});

test('shows the qualifying date used for a suggested purchase match', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[0],
    options: [{ ...kitchen, qualifyingDate: '2026-12-02', dateGapDays: 1 }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'View order details' }));
  expect(screen.getByText(/Matching date: 2026-12-02/)).toBeInTheDocument();
});

test('shows the qualifying shipment date when reviewing a conflict', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[2],
    options: [{ ...charger, qualifyingDate: '2026-12-02', dateGapDays: 3 }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  expect(screen.getByText(/Matching date: 2026-12-02/)).toBeInTheDocument();
});

test('shows imported ZIP item prices in expanded order details', async () => {
  const user = userEvent.setup();
  const row = { ...rows[0], options: [{ ...kitchen, lineTotals: ['53.11'] }] };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'View order details' }));
  expect(screen.getByText(/53\.11 USD/)).toBeInTheDocument();
});

test('preserves fractional CLP line totals in the attachment selection', async () => {
  const user = userEvent.setup();
  const onAttachSelected = vi.fn();
  const row = {
    ...rows[0],
    currency: 'CLP',
    amount: -12349,
    snapshot: {
      id: 'kitchen',
      account: 'a',
      date: '2026-12-01',
      amount: -12349,
      payee: null,
      payeeName: 'Amazon',
      notes: null,
    },
    options: [
      { ...kitchen, amount: 12349, currency: 'CLP', lineTotals: ['123.49'] },
    ],
  };
  render(
    <AmazonMatchReview rows={[row]} onAttachSelected={onAttachSelected} />,
  );
  await user.click(screen.getByRole('button', { name: 'Attach selected (1)' }));
  expect(
    onAttachSelected.mock.calls[0][0].entries[0].details.items[0].lineTotal,
  ).toContain('123.49');
});

test('shows imported ZIP item prices when searching orders manually', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[3],
    manualOptions: [{ ...kitchen, lineTotals: ['53.11'], currency: 'USD' }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  expect(screen.getByText(/53\.11 USD/)).toBeInTheDocument();
});

test('shows fractional stored yen amounts accurately in PDF mismatch warnings', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[3],
    amount: -499999,
    currency: 'JPY',
    manualOptions: [{ ...kitchen, amount: 500000, currency: 'JPY' }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  expect(screen.getByText(/4,999\.99/)).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.click(screen.getByRole('button', { name: 'Select' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent(/Bank charge: .*4,999\.99/);
  expect(dialog).toHaveTextContent(/Difference: .*0\.01/);
});

test('preserves Actual fractional amounts in ZIP currency mismatch warnings', async () => {
  const user = userEvent.setup();
  const row = {
    ...rows[3],
    amount: -12345,
    currency: 'CLP',
    manualOptions: [{ ...kitchen, amount: 12300, currency: 'CLP' }],
  };
  render(<AmazonMatchReview rows={[row]} />);
  await user.click(screen.getByRole('button', { name: 'Unmatched 1' }));
  await user.click(
    screen.getByRole('button', { name: 'Search Amazon orders' }),
  );
  await user.click(screen.getByRole('button', { name: 'Select' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent(/Bank charge: .*123\.45/);
  expect(dialog).toHaveTextContent(/Difference: .*0\.45/);
});

test('requires an explicit replacement choice and does not reselect it with Select all', async () => {
  const user = userEvent.setup();
  const attached = {
    ...rows[4],
    options: [charger],
    attachment: {
      status: 'different' as const,
      current: 'Old details',
      proposed: 'New details',
      option: charger,
    },
  };
  render(<AmazonMatchReview rows={[rows[0], attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Compare Amazon details' }),
  );
  expect(screen.getByText('Old details')).toBeInTheDocument();
  expect(screen.getByText('New details')).toBeInTheDocument();
  expect(
    screen.getByText(/edits inside the Amazon markers will be overwritten/i),
  ).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  expect(screen.getByRole('checkbox')).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Deselect all' }));
  await user.click(screen.getByRole('button', { name: 'Select all' }));
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

test('explains why a PDF cannot replace protected Amazon details', async () => {
  const user = userEvent.setup();
  const attached = {
    ...rows[4],
    attachment: {
      status: 'unavailable' as const,
      pdfBlockReason: 'not-pdf-only' as const,
    },
  };
  render(<AmazonMatchReview rows={[attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  expect(
    screen.getByText(/PDF cannot replace priced or uncertain Amazon details/),
  ).toBeInTheDocument();
});

test('explains why an unfamiliar Amazon Notes block cannot be replaced', async () => {
  const user = userEvent.setup();
  const attached = {
    ...rows[4],
    attachment: { status: 'unavailable' as const, unsafeZipReplacement: true },
  };
  render(<AmazonMatchReview rows={[attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  expect(
    screen.getByText(/existing Amazon Notes are incomplete or unfamiliar/),
  ).toBeInTheDocument();
});

test('requires confirmation when a replacement amount differs from the transaction', async () => {
  const user = userEvent.setup();
  const attached = {
    ...rows[4],
    options: [kitchen],
    attachment: {
      status: 'different' as const,
      current: 'Old details',
      proposed: 'New details',
      option: kitchen,
    },
  };
  render(<AmazonMatchReview rows={[attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Compare Amazon details' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  expect(screen.getByRole('dialog')).toHaveTextContent('Difference: $34.12');
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
  );
  expect(
    screen.queryByText('Replacement selected; nothing has been saved.'),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Use this order anyway' }),
  );
  expect(
    screen.getByText('Replacement selected; nothing has been saved.'),
  ).toBeInTheDocument();
});

test('requires mismatch confirmation when ZIP yen amounts use different units from Actual', async () => {
  const user = userEvent.setup();
  const option = { ...charger, amount: 500000, currency: 'JPY' };
  const attached = {
    ...rows[4],
    currency: 'JPY',
    amount: -5000,
    options: [option],
    attachment: {
      status: 'different' as const,
      current: 'Old details',
      proposed: 'New details',
      option,
    },
  };
  render(<AmazonMatchReview rows={[attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Compare Amazon details' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  const dialog = screen.getByRole('dialog', { name: 'Amounts do not match' });
  expect(dialog).toHaveTextContent('5,000');
  expect(dialog).toHaveTextContent('50');
});

test('does not warn when a normalized ZIP yen purchase equals the bank charge', async () => {
  const user = userEvent.setup();
  const option = { ...charger, amount: 500000, currency: 'JPY' };
  const attached = {
    ...rows[4],
    currency: 'JPY',
    amount: -500000,
    options: [option],
    attachment: {
      status: 'different' as const,
      current: 'Old details',
      proposed: 'New details',
      option,
    },
  };
  render(<AmazonMatchReview rows={[attached]} />);
  await user.click(
    screen.getByRole('button', { name: 'Previously attached 1' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Compare Amazon details' }),
  );
  await user.click(
    screen.getByRole('button', { name: 'Replace Amazon details' }),
  );
  expect(
    screen.queryByRole('dialog', { name: 'Amounts do not match' }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText('Replacement selected; nothing has been saved.'),
  ).toBeInTheDocument();
});

test('deselection clears a manual radio choice using the keyboard', async () => {
  const user = userEvent.setup();
  render(<AmazonMatchReview rows={[rows[2]]} />);
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  const radio = screen.getAllByRole('radio')[0];
  radio.focus();
  await user.keyboard(' ');
  expect(radio).toBeChecked();
  const checkbox = screen.getByRole('checkbox');
  checkbox.focus();
  await user.keyboard(' ');
  expect(radio).not.toBeChecked();
  expect(screen.queryByText(/Selected:/)).not.toBeInTheDocument();
});

test('requires confirmation for unknown refund destinations', async () => {
  const user = userEvent.setup();
  const refund = {
    ...rows[2],
    amount: 1899,
    options: [
      { ...charger, kind: 'refund' as const, unknownDestination: true },
    ],
  };
  render(<AmazonMatchReview rows={[refund]} />);
  await user.click(screen.getByRole('button', { name: 'Needs review 1' }));
  await user.click(screen.getByRole('button', { name: 'Review options' }));
  await user.click(screen.getByRole('radio'));
  expect(
    screen.getByRole('dialog', { name: 'Confirm refund destination' }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('radio')).not.toBeChecked();
  await user.click(screen.getByRole('radio'));
  await user.click(screen.getByRole('button', { name: 'Select refund' }));
  expect(screen.getByRole('radio')).toBeChecked();
});
