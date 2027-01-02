import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { readAmazonPdfBatch } from './amazon-pdf-import';
import { AmazonPdfUpload } from './AmazonPdfUpload';

vi.mock('./amazon-pdf-import', () => ({
  MAX_AMAZON_PDF_FILES: 20,
  readAmazonPdfBatch: vi.fn(),
}));

const order = {
  status: 'valid' as const,
  orderId: '000-0000000-0000001',
  date: '2000-01-01',
  total: '12.00',
  currency: 'USD',
  products: ['Synthetic item'],
};
const ready = {
  files: [
    {
      name: 'one.pdf',
      observations: 1,
      validCount: 1,
      skippedCount: 0,
      duplicateCount: 0,
      conflictingCount: 0,
    },
  ],
  orders: [order],
  conflictingOrderIds: [],
  duplicateCount: 0,
  skippedCount: 0,
  ready: true,
};

beforeEach(() => vi.resetAllMocks());

test('requires an explicit compatible currency and a click before matching', async () => {
  vi.mocked(readAmazonPdfBatch).mockResolvedValue(ready);
  const user = userEvent.setup();
  const onFindMatches = vi.fn();
  render(
    <AmazonPdfUpload
      currencyCode="USD"
      canMatch
      onStagedChange={vi.fn()}
      onFindMatches={onFindMatches}
    />,
  );
  await user.upload(
    screen.getByLabelText('Amazon order history PDFs'),
    new File(['synthetic'], 'one.pdf', { type: 'application/pdf' }),
  );
  expect(readAmazonPdfBatch).not.toHaveBeenCalled();
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'EUR',
  );
  expect(readAmazonPdfBatch).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Find matches' })).toBeDisabled();
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'USD',
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Find matches' })).toBeEnabled(),
  );
  expect(onFindMatches).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Find matches' }));
  expect(onFindMatches).toHaveBeenCalledWith(
    { source: 'pdf', orders: [order] },
    'one.pdf',
    'USD',
  );
});

test('failed files block matching and removal reruns the remaining batch', async () => {
  vi.mocked(readAmazonPdfBatch)
    .mockResolvedValueOnce({
      ...ready,
      ready: false,
      files: [ready.files[0], { name: 'bad.pdf', error: 'unreadable' }],
    })
    .mockResolvedValueOnce(ready);
  const user = userEvent.setup();
  render(
    <AmazonPdfUpload
      currencyCode="USD"
      canMatch
      onStagedChange={vi.fn()}
      onFindMatches={vi.fn()}
    />,
  );
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'USD',
  );
  await user.upload(screen.getByLabelText('Amazon order history PDFs'), [
    new File(['one'], 'one.pdf', { type: 'application/pdf' }),
    new File(['bad'], 'bad.pdf', { type: 'application/pdf' }),
  ]);
  expect(
    await screen.findByText(/Could not read this file/),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Find matches' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove bad.pdf' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Find matches' })).toBeEnabled(),
  );
  expect(readAmazonPdfBatch).toHaveBeenCalledTimes(2);
});

test('blocks an incompatible minor-unit scale when the budget has no currency', async () => {
  const user = userEvent.setup();
  render(
    <AmazonPdfUpload
      currencyCode=""
      canMatch
      onStagedChange={vi.fn()}
      onFindMatches={vi.fn()}
    />,
  );
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'JPY',
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Set this currency in budget settings',
  );
  expect(readAmazonPdfBatch).not.toHaveBeenCalled();
});

test('accepts another dropped PDF after staging files', async () => {
  vi.mocked(readAmazonPdfBatch).mockResolvedValue(ready);
  const user = userEvent.setup();
  render(
    <AmazonPdfUpload
      currencyCode="USD"
      canMatch
      onStagedChange={vi.fn()}
      onFindMatches={vi.fn()}
    />,
  );
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'USD',
  );
  await user.upload(
    screen.getByLabelText('Amazon order history PDFs'),
    new File(['one'], 'one.pdf', { type: 'application/pdf' }),
  );
  await waitFor(() => expect(screen.getByText('one.pdf')).toBeInTheDocument());
  fireEvent.drop(
    screen.getByRole('button', { name: 'Add PDFs' }).parentElement!,
    {
      dataTransfer: {
        files: [new File(['two'], 'two.pdf', { type: 'application/pdf' })],
      },
    },
  );
  await waitFor(() => expect(screen.getByText('two.pdf')).toBeInTheDocument());
  expect(vi.mocked(readAmazonPdfBatch).mock.calls.at(-1)?.[0]).toHaveLength(2);
});

test('ignores a late PDF result after its file is removed', async () => {
  let resolveRead!: (value: typeof ready) => void;
  vi.mocked(readAmazonPdfBatch).mockImplementation(
    () =>
      new Promise(resolve => {
        resolveRead = resolve;
      }),
  );
  const user = userEvent.setup();
  render(
    <AmazonPdfUpload
      currencyCode="USD"
      canMatch
      onStagedChange={vi.fn()}
      onFindMatches={vi.fn()}
    />,
  );
  await user.selectOptions(
    screen.getByLabelText('Currency of these orders'),
    'USD',
  );
  await user.upload(
    screen.getByLabelText('Amazon order history PDFs'),
    new File(['one'], 'one.pdf', { type: 'application/pdf' }),
  );
  await waitFor(() => expect(readAmazonPdfBatch).toHaveBeenCalledOnce());
  const signal = vi.mocked(readAmazonPdfBatch).mock.calls[0][2];
  await user.click(screen.getByRole('button', { name: 'Remove one.pdf' }));
  expect(signal.aborted).toBe(true);
  await act(async () => resolveRead(ready));
  expect(screen.queryByText(/orders ready/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Find matches' })).toBeDisabled();
});
