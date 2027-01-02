import { join } from 'path';

import type { Locator, Page } from '@playwright/test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

import { expect, test } from './fixtures';
import type { AccountPage } from './page-models/account-page';
import { ConfigurationPage } from './page-models/configuration-page';
import { Navigation } from './page-models/navigation';

test.describe('Accounts', () => {
  let page: Page;
  let navigation: Navigation;
  let configurationPage: ConfigurationPage;
  let accountPage: AccountPage;

  test.beforeEach(async ({ browser }) => {
    page = await browser.newPage();
    navigation = new Navigation(page);
    configurationPage = new ConfigurationPage(page);

    await page.goto('/');
    await configurationPage.createTestFile();
  });

  test.afterEach(async () => {
    await page?.close();
  });

  test('Amazon Review preserves checked rows and never broadens an empty search', async () => {
    accountPage = await navigation.goToAccountPage('All accounts');
    await accountPage.waitFor();
    const open = page.getByRole('button', { name: 'Amazon Review' });
    const back = page.getByRole('button', { name: 'Back to Accounts' });
    await accountPage.selectNthTransaction(0);
    await accountPage.selectNthTransaction(1);
    await open.click();
    await expect(
      page.getByRole('heading', { name: 'Amazon Review' }),
    ).toBeVisible();
    const selectedScope = page.getByText(
      'All Accounts · Selected transactions: 2',
    );
    await expect(selectedScope).toBeVisible();
    const desktopPrivacyButton = page.getByRole('button', {
      name: /^(Enable|Disable) privacy mode$/,
    });
    await expect(desktopPrivacyButton).toBeVisible();
    await page.setViewportSize({ width: 460, height: 800 });
    await expect(desktopPrivacyButton).toBeHidden();
    await expect(selectedScope).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(desktopPrivacyButton).toBeVisible();
    await expect(selectedScope).toBeVisible();
    await back.click();
    await expect(accountPage.selectButton).toHaveText('2 transactions');

    accountPage = await navigation.goToAccountPage('Roth IRA');
    await accountPage.waitFor();
    const search = page.getByPlaceholder('Search', { exact: true });
    await search.fill('nonexistent-fin126');
    await expect(
      page.getByText('No transactions', { exact: true }),
    ).toBeVisible();
    await open.click();
    await expect(
      page.getByText('Roth IRA · Transactions in scope: 0'),
    ).toBeVisible();
    await back.click();
    await expect(search).toHaveValue('nonexistent-fin126');
    await expect(accountPage.accountName).toHaveText('Roth IRA');
  });

  test('Amazon Review protects new drafts and counts a split purchase once', async () => {
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    const open = page.getByRole('button', { name: 'Amazon Review' });
    await open.click();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await accountPage.enterSingleTransaction({
      payee: 'Pending draft',
      debit: '12.34',
    });
    await expect(open).toBeDisabled();
    await page.goForward({ waitUntil: 'commit' });
    await expect(accountPage.getEnteredTransaction().payee).toContainText(
      'Pending draft',
    );
    await page.goBack({ waitUntil: 'commit' });
    await accountPage.cancelTransactionButton.click();
    await accountPage.createSplitTransaction([
      { debit: '123.47', payee: 'Synthetic Split' },
      { debit: '100.00', category: 'General' },
      { debit: '23.47', category: 'Bills' },
    ]);
    await page.getByPlaceholder('Search', { exact: true }).fill('123.47');
    await open.click();
    await expect(
      page.getByText('Bank of America · Transactions in scope: 1', {
        exact: true,
      }),
    ).toBeVisible();
  });

  test('Amazon Review reads a local ZIP and lets the user remove or retry it', async () => {
    accountPage = await navigation.goToAccountPage('All accounts');
    await accountPage.waitFor();
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    const input = page.getByLabel('Amazon export ZIP');
    await page.screenshot({
      path: test.info().outputPath('amazon-zip-chooser.png'),
    });
    await input.setInputFiles({
      name: 'bad.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('not a ZIP'),
    });
    await expect(page.getByRole('alert')).toContainText(
      'Could not read this ZIP',
    );

    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          'synthetic-1,USD,Synthetic purchase,13.50,2026-11-30,2026-12-01,Closed,1',
        ].join('\n'),
      ),
    );
    const zip = await writer.close();
    const fileChooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose Amazon ZIP' }).click();
    await (
      await fileChooser
    ).setFiles({
      name: 'synthetic-amazon-export.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await expect(page.getByText(/1 positive order total/)).toBeVisible();
    await expect(
      page.getByText('No refund details found. Purchases only.'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('amazon-zip-ready.png'),
    });
    await page.getByRole('button', { name: 'Remove ZIP' }).click();
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toHaveCount(0);

    const droppedZip = await page.evaluateHandle(
      bytes => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([new Uint8Array(bytes)], 'dropped.zip', {
            type: 'application/zip',
          }),
        );
        return transfer;
      },
      Array.from(new Uint8Array(await zip.arrayBuffer())),
    );
    const dropZone = page.getByText(
      'Or drop one original Amazon export ZIP here.',
    );
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await dropZone.dispatchEvent('dragenter', { dataTransfer: droppedZip });
    await dropZone.dispatchEvent('dragover', { dataTransfer: droppedZip });
    await dropZone.dispatchEvent('drop', { dataTransfer: droppedZip });
    await droppedZip.dispose();
    await expect(page.getByText('dropped.zip')).toBeVisible();
    expect(pageErrors).toEqual([]);
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();
    await expect(accountPage.accountName).toHaveText('All Accounts');
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();

    const yenExport = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await yenExport.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity\nsynthetic-2,JPY,Synthetic purchase,1350,2026-11-30,2026-12-01,Closed,1',
      ),
    );
    await input.setInputFiles({
      name: 'synthetic-yen-export.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await (await yenExport.close()).arrayBuffer()),
    });
    await expect(
      page.getByText(/Choose your budget currency in Settings/),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Find matches' }),
    ).toBeDisabled();
  });

  test('Amazon Review confirms and undoes resolved matches', async () => {
    await page.evaluate(async () => {
      const account = (await window.$send('accounts-get')).find(
        row => row.name === 'Bank of America',
      );
      if (!account) throw new Error('Missing demo account');
      const payee = await window.$send('payee-create', {
        name: 'Amazon Mktpl*FIN134',
      });
      await window.$send('transactions-batch-update', {
        added: [
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: -5311,
            notes: 'FIN134 fixture conflict',
          },
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: -4800,
            notes: 'FIN134 fixture manual',
          },
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: -1425,
            notes:
              'FIN134 fixture attached\n\n[Amazon Order: attached]\n- Old product ($14.25)\n[/Amazon]',
          },
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: 500,
            notes: 'FIN134 fixture refund',
          },
        ],
      });
    });
    const readFixtureTransactions = () =>
      page.evaluate(async () => {
        const { data } = await window.$query(
          window
            .$q('transactions')
            .filter({ notes: { $like: 'FIN134 fixture%' } })
            .select(['id', 'amount', 'payee', 'notes']),
        );
        return data.sort((left, right) => left.id.localeCompare(right.id));
      });
    const beforeReview = await readFixtureTransactions();
    expect(beforeReview).toHaveLength(4);
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    await page
      .getByPlaceholder('Search', { exact: true })
      .fill('FIN134 fixture');
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          'order-one,USD,First synthetic order,53.11,2026-12-01,2026-12-01,Closed,1',
          'order-two,USD,Second synthetic order,53.11,2026-12-01,2026-12-01,Closed,1',
          'manual-order,USD,Out of window product,53.11,2026-10-01,2026-10-01,Closed,1',
          'attached,USD,New product,14.25,2026-12-01,2026-12-01,Closed,1',
        ].join('\n'),
      ),
    );
    await writer.add(
      'Your Returns & Refunds/Refund Details.csv',
      new TextReader(
        'Order ID,Currency,Refund Amount,Refund Date,Payment Status\norder-one,USD,5.00,2026-12-01,Completed',
      ),
    );
    const zip = await writer.close();
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    await page.getByLabel('Amazon export ZIP').setInputFiles({
      name: 'synthetic-fin134.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await expect(page.getByText('4 positive order totals')).toBeVisible();
    const currency = page.getByLabel(
      'Currency of the transactions in this budget',
    );
    if (await currency.isVisible()) await currency.selectOption('USD');
    await page.getByRole('button', { name: 'Find matches' }).click();
    const results = page.getByRole('region', { name: 'Amazon match results' });
    await results.getByRole('button', { name: /Needs review/ }).click();
    const conflict = results.getByRole('row').filter({ hasText: '-$53.11' });
    await conflict.getByRole('button', { name: 'Review options' }).click();
    await expect(results.getByRole('radio')).toHaveCount(2);
    await results.getByRole('radio').first().check();
    await expect(conflict.getByRole('checkbox')).toBeChecked();
    await page.screenshot({
      path: test.info().outputPath('fin134-conflict.png'),
    });
    const refund = results.getByRole('row').filter({ hasText: '$5.00' });
    await refund.getByRole('button', { name: 'Review options' }).click();
    const refundChoices = refund.locator('xpath=following-sibling::tr[1]');
    await expect(refundChoices.getByText('Original order items')).toBeVisible();
    await refundChoices.getByRole('radio').click();
    await page.getByRole('button', { name: 'Select refund' }).click();
    await expect(refund.getByRole('checkbox')).toBeChecked();
    await results.getByRole('button', { name: /Unmatched/ }).click();
    const manual = results.getByRole('row').filter({ hasText: '-$48.00' });
    await manual.getByRole('button', { name: 'Search Amazon orders' }).click();
    await results
      .getByRole('searchbox', { name: 'Search imported Amazon orders' })
      .fill('Out of window');
    await results.getByRole('button', { name: 'Select', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Amounts do not match' }),
    ).toContainText('$5.11');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(manual.getByRole('checkbox')).toHaveCount(0);
    await results.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Use this order anyway' }).click();
    await expect(manual.getByRole('checkbox')).toBeChecked();
    await results.getByRole('button', { name: /Previously attached/ }).click();
    const attached = results.getByRole('row').filter({ hasText: '-$14.25' });
    await attached
      .getByRole('button', { name: 'Compare Amazon details' })
      .click();
    await expect(results).toContainText('Old product');
    await expect(results).toContainText('New product');
    await results
      .getByRole('button', { name: 'Replace Amazon details' })
      .click();
    await expect(attached.getByRole('checkbox')).toBeChecked();
    await expect(results.getByRole('status')).toContainText('4 selected');
    await expect(
      results.getByRole('button', { name: /Attach selected/ }),
    ).toBeEnabled();
    await page.screenshot({
      path: test.info().outputPath('fin134-replacement.png'),
    });
    await results.getByRole('button', { name: /Attach selected/ }).click();
    const confirmation = page.getByRole('dialog', {
      name: 'Confirm Amazon attachments',
    });
    await expect(confirmation).toContainText('Total transactions: 4');
    await page.screenshot({
      path: test.info().outputPath('fin135-confirm.png'),
    });
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    expect(await readFixtureTransactions()).toEqual(beforeReview);
    await page.evaluate(() => {
      Object.defineProperty(globalThis.crypto, 'randomUUID', {
        value: undefined,
        configurable: true,
      });
    });
    await results.getByRole('button', { name: /Attach selected/ }).click();
    await confirmation
      .getByRole('button', { name: 'Confirm attachments' })
      .click();
    await expect(page.getByText('4 transactions updated.')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Order history PDFs' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Undo', exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('fin135-success.png'),
    });
    expect(
      (await readFixtureTransactions()).filter(row =>
        row.notes?.includes('[Amazon '),
      ),
    ).toHaveLength(4);
    const refundNotes = (await readFixtureTransactions()).find(
      row => row.amount === 500,
    )?.notes;
    expect(refundNotes).toContain('Refund date: 2026-12-01');
    expect(refundNotes).toContain('Refund amount: USD 5.00');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByText('Amazon attachments undone.')).toBeVisible();
    expect(await readFixtureTransactions()).toEqual(beforeReview);
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();
    await expect(
      accountPage.transactionTableRow
        .filter({ hasText: 'FIN134 fixture conflict' })
        .getByTestId('notes'),
    ).toHaveText('FIN134 fixture conflict');
    await page.keyboard.press('Control+Shift+z');
    await expect
      .poll(
        async () =>
          (await readFixtureTransactions()).filter(row =>
            row.notes?.includes('[Amazon '),
          ).length,
      )
      .toBe(4);
    await page.keyboard.press('Control+z');
    await expect.poll(readFixtureTransactions).toEqual(beforeReview);
    await page.screenshot({ path: test.info().outputPath('fin135-redo.png') });
    await expect(page.getByText('FIN134 fixture conflict')).toBeVisible();
    await expect(page.getByText('Old product', { exact: false })).toBeVisible();
    expect(await readFixtureTransactions()).toEqual(beforeReview);
  });

  test('Amazon Review finds a full order in checked or filtered scope without writing Notes', async () => {
    await page.evaluate(async () => {
      const { $send } = window;
      const accounts = await $send('accounts-get');
      const account = accounts.find(row => row.name === 'Bank of America');
      if (!account) throw new Error('Missing demo account');
      const payee = await $send('payee-create', { name: 'Amazon Mktpl*E2E' });
      await $send('transactions-batch-update', {
        added: [
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: -5311,
            notes: 'FIN133 fixture - keep my note',
          },
          {
            id: crypto.randomUUID(),
            account: account.id,
            date: '2026-12-01',
            payee,
            amount: 500,
            notes: 'FIN133 fixture - gift refund',
          },
        ],
      });
    });
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();

    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          '112-1234567-1234567,USD,Synthetic kettle,30.86,2026-11-30,2026-12-01,Closed,1',
          '112-1234567-1234567,USD,Synthetic kitchen tools,22.25,2026-11-30,2026-12-01,Closed,1',
          '112-1234567-1234568,USD,Synthetic promotional item,0.00,2026-11-30,2026-12-01,Closed,1',
        ].join('\n'),
      ),
    );
    await writer.add(
      'Your Returns & Refunds/Refund Details.csv',
      new TextReader(
        'Order ID,Currency,Refund Amount,Refund Date,Payment Status\n112-1234567-1234567,USD,5.00,2026-12-01,Completed',
      ),
    );
    await writer.add(
      'Additional Data/Your Orders.Returns.1/Your Orders.Returns.1.csv',
      new TextReader(
        'Order ID,Currency Code,Refund Amount,Refund Destination\n112-1234567-1234567,USD,5.00,ElectronicGiftCertificate',
      ),
    );
    const zip = await writer.close();
    const file = {
      name: 'synthetic-amazon-export.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    };

    const open = page.getByRole('button', { name: 'Amazon Review' });
    const find = page.getByRole('button', { name: 'Find matches' });
    const results = page.getByRole('region', { name: 'Amazon match results' });
    const back = page.getByRole('button', { name: 'Back to Accounts' });
    const search = page.getByPlaceholder('Search', { exact: true });
    async function upload() {
      await open.click();
      await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
      await page.getByLabel('Amazon export ZIP').setInputFiles(file);
      await expect(find).toBeVisible();
      const currency = page.getByLabel(
        'Currency of the transactions in this budget',
      );
      if (await currency.isVisible()) await currency.selectOption('USD');
      await expect(find).toBeEnabled();
    }
    await search.fill('FIN133 fixture');
    const charge = accountPage.transactionTableRow.filter({
      hasText: 'FIN133 fixture - keep my note',
    });
    await charge.getByTestId('select').click();
    await upload();
    await expect(
      page.getByText('Bank of America · Selected transactions: 1'),
    ).toBeVisible();
    await expect(page.getByText('✓ Found', { exact: true })).toHaveCount(3);
    await expect(page.getByText(/1 positive order total/)).toBeVisible();
    await expect(
      page.getByText(/1 gift certificate refund.* excluded/),
    ).toBeVisible();
    await expect(results).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('amazon-ready.png') });
    await find.click();
    await expect(
      results.getByRole('button', { name: 'Matched 1', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'All 1', exact: true }),
    ).toBeVisible();
    await expect(results.getByText('Synthetic kettle')).toBeVisible();
    await expect(results.getByText('Synthetic kitchen tools')).toBeVisible();
    await expect(
      results.getByRole('button', { name: /Attach selected/ }),
    ).toBeEnabled();
    await page.screenshot({
      path: test.info().outputPath('amazon-matches.png'),
    });
    await back.click();
    await page.getByRole('button', { name: 'Keep reviewing' }).click();
    await expect(results.getByText('Synthetic kettle')).toBeVisible();
    await back.click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();
    await expect(charge.getByTestId('notes')).toHaveText(
      'FIN133 fixture - keep my note',
    );
    await expect(charge.getByTestId('debit')).toHaveText('53.11');
    await expect(search).toHaveValue('FIN133 fixture');

    await page.evaluate(async () => {
      const { $send } = window;
      const account = (await $send('accounts-get')).find(
        row => row.name === 'Ally Savings',
      );
      if (!account) throw new Error('Missing second demo account');
      await $send('transactions-batch-update', {
        added: Array.from({ length: 160 }, () => ({
          id: crypto.randomUUID(),
          account: account.id,
          date: '2026-12-02',
          amount: -100,
          notes: 'FIN133 fixture - not Amazon',
        })),
      });
    });

    accountPage = await navigation.goToAccountPage('All accounts');
    await accountPage.waitFor();
    await expect(search).toHaveValue('');
    await search.fill('FIN133 fixture');
    await expect(
      page.getByText('FIN133 fixture - not Amazon').first(),
    ).toBeVisible();
    await expect(
      page.getByText('FIN133 fixture - keep my note', { exact: true }),
    ).toHaveCount(0);
    await expect(search).toHaveValue('FIN133 fixture');
    await upload();
    await expect(
      page.getByText('All Accounts · Transactions in scope: 162'),
    ).toBeVisible();
    await find.click();
    await expect(
      results.getByRole('button', { name: 'Matched 1', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'Unmatched 1', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'All 2', exact: true }),
    ).toBeVisible();

    await back.click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();
    await page.evaluate(async () => {
      const { $send } = window;
      const account = (await $send('accounts-get')).find(
        row => row.name === 'Ally Savings',
      );
      if (!account) throw new Error('Missing second demo account');
      await $send('transaction-add', {
        id: crypto.randomUUID(),
        account: account.id,
        date: '2026-12-01',
        amount: -5311,
        notes:
          '[Amazon Order: 112-1234567-1234567]\n- Prior purchase ($53.11)\n[/Amazon]',
      });
    });
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    await search.fill('FIN133 fixture - keep my note');
    await upload();
    await expect(
      page.getByText('Bank of America · Transactions in scope: 1'),
    ).toBeVisible();
    await find.click();
    await expect(
      results.getByRole('button', { name: 'Matched 0', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'Unmatched 1', exact: true }),
    ).toBeVisible();
  });

  test('Amazon Review restores purchase eligibility after removing a cross-account attachment', async () => {
    test.setTimeout(120_000);
    await page.evaluate(async () => {
      const accounts = await window.$send('accounts-get');
      const first = accounts.find(row => row.name === 'Bank of America');
      const second = accounts.find(row => row.name === 'Ally Savings');
      if (!first || !second) throw new Error('Missing synthetic demo accounts');
      const payee = await window.$send('payee-create', {
        name: 'Amazon Mktpl*FIN136',
      });
      await window.$send('transactions-batch-update', {
        added: [
          {
            id: crypto.randomUUID(),
            account: first.id,
            date: '2026-12-01',
            payee,
            amount: -5311,
            notes: 'FIN136 first purchase',
          },
          {
            id: crypto.randomUUID(),
            account: second.id,
            date: '2026-12-01',
            payee,
            amount: -5311,
            notes: 'FIN136 second purchase',
          },
          {
            id: crypto.randomUUID(),
            account: second.id,
            date: '2026-12-01',
            payee,
            amount: 500,
            notes: 'FIN136 separate refund',
          },
        ],
      });
    });
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          'order-fin136,USD,Coffee,30.86,2026-11-30,2026-11-30,Closed,1',
          'order-fin136,USD,Snacks,12.98,2026-11-30,2026-12-01,Closed,1',
          'order-fin136,USD,Cereal,9.27,2026-11-30,2026-12-01,Closed,1',
        ].join('\n'),
      ),
    );
    await writer.add(
      'Your Returns & Refunds/Refund Details.csv',
      new TextReader(
        'Order ID,Currency,Refund Amount,Refund Date,Payment Status\norder-fin136,USD,5.00,2026-12-01,Completed',
      ),
    );
    await writer.add(
      'Additional Data/Your Orders.Returns.1/Your Orders.Returns.1.csv',
      new TextReader(
        'Order ID,Currency Code,Refund Amount,Refund Destination\norder-fin136,USD,5.00,CreditCard',
      ),
    );
    const zip = await writer.close();
    const file = {
      name: 'synthetic-cross-account.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    };
    const openReview = async () => {
      await page.getByRole('button', { name: 'Amazon Review' }).click();
      await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
      await page.getByLabel('Amazon export ZIP').setInputFiles(file);
      await expect(
        page.getByText('Order history', { exact: true }),
      ).toBeVisible();
      const currency = page.getByLabel(
        'Currency of the transactions in this budget',
      );
      if (await currency.isVisible()) await currency.selectOption('USD');
      await page.getByRole('button', { name: 'Find matches' }).click();
      return page.getByRole('region', { name: 'Amazon match results' });
    };
    const leaveReview = async () => {
      await page.getByRole('button', { name: 'Back to Accounts' }).click();
      await page.getByRole('button', { name: 'Discard and leave' }).click();
    };

    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    await page
      .getByPlaceholder('Search', { exact: true })
      .fill('FIN136 first purchase');
    let results = await openReview();
    await expect(
      results.getByRole('button', { name: 'Matched 1', exact: true }),
    ).toBeVisible();
    await results.getByRole('button', { name: /Attach selected/ }).click();
    await page
      .getByRole('dialog', { name: 'Confirm Amazon attachments' })
      .getByRole('button', { name: 'Confirm attachments' })
      .click();
    await expect(page.getByText('1 transactions updated.')).toBeVisible();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();

    accountPage = await navigation.goToAccountPage('Ally Savings');
    await accountPage.waitFor();
    await page.getByPlaceholder('Search', { exact: true }).fill('FIN136');
    results = await openReview();
    await expect(
      results.getByRole('button', { name: 'Matched 1', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'Unmatched 1', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByText('Refund · Original order items'),
    ).toBeVisible();
    await leaveReview();

    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    await page
      .getByPlaceholder('Search', { exact: true })
      .fill('FIN136 first purchase');
    const notes = accountPage.transactionTableRow
      .filter({ hasText: 'FIN136 first purchase' })
      .getByTestId('notes');
    await expect(notes).toContainText('[Amazon Order: order-fin136]');
    await notes.click();
    await page
      .getByRole('combobox', { name: 'Notes' })
      .fill('FIN136 first purchase');
    await page.keyboard.press('Tab');
    await expect(notes).toHaveText('FIN136 first purchase');

    accountPage = await navigation.goToAccountPage('Ally Savings');
    await accountPage.waitFor();
    await page.getByPlaceholder('Search', { exact: true }).fill('FIN136');
    results = await openReview();
    await expect(
      results.getByRole('button', { name: 'Matched 2', exact: true }),
    ).toBeVisible();
    await expect(
      results.getByText('Refund · Original order items'),
    ).toBeVisible();
    await leaveReview();
  });

  test('Amazon Review keeps hundreds of matches usable at narrow and wide widths', async () => {
    test.setTimeout(120_000);
    await page.evaluate(async () => {
      const account = (await window.$send('accounts-get')).find(
        row => row.name === 'Bank of America',
      );
      if (!account) throw new Error('Missing synthetic demo account');
      const payee = await window.$send('payee-create', {
        name: 'Amazon Mktpl*FIN136LARGE',
      });
      await window.$send('transactions-batch-update', {
        added: Array.from({ length: 201 }, (_, index) => ({
          id: crypto.randomUUID(),
          account: account.id,
          date: '2026-12-01',
          payee,
          amount: -(10000 + index),
          notes: `FIN136 large fixture ${index}`,
        })),
      });
    });
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(
      'Your Amazon Orders/Order History.csv',
      new TextReader(
        [
          'Order ID,Currency,Product Name,Total Amount,Order Date,Ship Date,Order Status,Original Quantity',
          ...Array.from(
            { length: 201 },
            (_, index) =>
              `order-${index},USD,Synthetic item ${index},${((10000 + index) / 100).toFixed(2)},2026-12-01,2026-12-01,Closed,1`,
          ),
        ].join('\n'),
      ),
    );
    const zip = await writer.close();
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.waitFor();
    await page
      .getByPlaceholder('Search', { exact: true })
      .fill('FIN136 large fixture');
    await page.getByRole('button', { name: 'Amazon Review' }).click();
    await page.getByRole('button', { name: 'Amazon export ZIP' }).click();
    await page.getByLabel('Amazon export ZIP').setInputFiles({
      name: 'synthetic-large-orders.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await expect(
      page.getByText('Order history', { exact: true }),
    ).toBeVisible();
    const currency = page.getByLabel(
      'Currency of the transactions in this budget',
    );
    if (await currency.isVisible()) await currency.selectOption('USD');
    await page.getByRole('button', { name: 'Find matches' }).click();
    const results = page.getByRole('region', { name: 'Amazon match results' });
    await expect(
      results.getByRole('button', { name: 'Matched 201', exact: true }),
    ).toBeVisible();
    const desktopPrivacyButton = page.getByRole('button', {
      name: /^(Enable|Disable) privacy mode$/,
    });
    await expect(desktopPrivacyButton).toBeVisible();
    await page.setViewportSize({ width: 460, height: 800 });
    await expect(desktopPrivacyButton).toBeHidden();
    const search = results.getByRole('searchbox', {
      name: 'Search Amazon match results',
    });
    await expect(search).toBeVisible();
    await search.fill('Synthetic item 200');
    await expect(results.getByRole('status')).toContainText(
      '200 hidden by filters',
    );
    const visibleRow = results
      .getByRole('row')
      .filter({ hasText: 'Synthetic item 200' });
    const checkbox = visibleRow.getByRole('checkbox');
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(checkbox).not.toBeChecked();
    await expect(results.getByRole('status')).toContainText('200 selected');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(desktopPrivacyButton).toBeVisible();
    await expect(search).toHaveValue('Synthetic item 200');
    await expect(results.getByRole('status')).toContainText('200 selected');
    await search.clear();
    const lastRow = results
      .getByRole('row')
      .filter({ hasText: 'Synthetic item 200' });
    await lastRow.scrollIntoViewIfNeeded();
    const rowBox = await lastRow.boundingBox();
    const containerBox = await results
      .getByRole('region', { name: 'Review transactions' })
      .boundingBox();
    if (!rowBox || !containerBox) throw new Error('Review row is not laid out');
    expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(
      containerBox.y + containerBox.height + 1,
    );
    await expect(
      results.getByRole('button', { name: /Attach selected/ }),
    ).toBeVisible();
    await page.setViewportSize({ width: 460, height: 800 });
    await expect(desktopPrivacyButton).toBeHidden();
    await page.getByRole('button', { name: 'Back to Accounts' }).click();
    await page.getByRole('button', { name: 'Discard and leave' }).click();
    await expect(page.getByLabel('Transaction list')).toBeVisible();
  });

  test('creates a new account and views the initial balance transaction', async () => {
    accountPage = await navigation.createAccount({
      name: 'New Account',
      offBudget: false,
      balance: 100,
    });

    const transaction = accountPage.getNthTransaction(0);
    await expect(transaction.payee).toHaveText('Starting Balance');
    await expect(transaction.notes).toHaveText('');
    await expect(transaction.category).toHaveText('Starting Balances');
    await expect(transaction.debit).toHaveText('');
    await expect(transaction.credit).toHaveText('100.00');
    await expect(page).toMatchThemeScreenshots();
  });

  test('account register widens amount columns for large balances', async () => {
    accountPage = await navigation.createAccount({
      name: 'Large Balance Account',
      offBudget: false,
      balance: 12345678.9,
    });

    const transaction = accountPage.getNthTransaction(0);
    await expect(transaction.credit).toHaveText('12,345,678.90');

    const creditBox = await transaction.credit.boundingBox();
    expect(creditBox?.width).toBeGreaterThan(100); // default width is 100px

    await expect(page).toMatchThemeScreenshots();
  });

  test('closes an account', async () => {
    accountPage = await navigation.goToAccountPage('Roth IRA');

    await expect(accountPage.accountName).toHaveText('Roth IRA');

    const modal = await accountPage.clickCloseAccount();
    await modal.selectTransferAccount('Vanguard 401k');
    await expect(page).toMatchThemeScreenshots();
    await modal.closeAccount();

    await expect(accountPage.accountName).toHaveText('Closed: Roth IRA');
    await expect(page).toMatchThemeScreenshots();
  });

  test('right clicking an account in sidebar opens context menu', async () => {
    await navigation.rightClickAccount('Roth IRA');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Rename' })).toBeVisible();
  });

  test('right clicking a transaction row opens context menu', async () => {
    accountPage = await navigation.createAccount({
      name: 'New Account',
      offBudget: false,
      balance: 100,
    });

    await accountPage.rightClickNthTransaction(0);
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Delete' })).toBeVisible();
  });

  test('updates the running balance after editing a transaction amount', async () => {
    accountPage = await navigation.createAccount({
      name: 'Running balance',
      offBudget: false,
      balance: 0,
    });
    await accountPage.waitFor();
    await accountPage.createSingleTransaction({
      payee: '',
      notes: 'editable transaction',
      credit: '10.00',
    });

    await accountPage.setTransactionColumnVisibility('balance', true);

    const transaction = accountPage.getNthTransaction(0);
    await expect(transaction.balance).toHaveText('10.00');

    await transaction.credit.click();
    const creditInput = transaction.credit.getByRole('textbox');
    await creditInput.selectText();
    await creditInput.pressSequentially('25.00');
    await page.keyboard.press('Tab');

    await expect(transaction.balance).toHaveText('25.00');
  });

  test('shows the running balance when sorted by date oldest first', async () => {
    accountPage = await navigation.createAccount({
      name: 'Running balance',
      offBudget: false,
      balance: 100,
    });
    await accountPage.waitFor();
    await accountPage.createSingleTransaction({ debit: '30.00' });
    await accountPage.createSingleTransaction({ credit: '5.00' });
    await accountPage.setTransactionColumnVisibility('balance', true);

    // The first click sorts newest first, the second oldest first.
    const dateHeader = page.getByRole('button', { name: 'Date', exact: true });
    await dateHeader.click();
    await expect(accountPage.getNthTransaction(0).credit).toHaveText('5.00');
    await dateHeader.click();

    await expect(accountPage.getNthTransaction(0).payee).toHaveText(
      'Starting Balance',
    );
    await expect(accountPage.getNthTransaction(0).balance).toHaveText('100.00');
    await expect(accountPage.getNthTransaction(1).balance).toHaveText('70.00');
    await expect(accountPage.getNthTransaction(2).balance).toHaveText('75.00');
  });

  test('bulk editing the date shows a properly formatted date picker', async () => {
    async function measure(locator: Locator) {
      const box = await locator.boundingBox();
      if (!box) {
        throw new Error('Could not measure the date picker modal');
      }
      return box;
    }

    accountPage = await navigation.goToAccountPage('Ally Savings');
    await accountPage.waitFor();

    await accountPage.selectNthTransaction(0);
    await accountPage.clickSelectAction('Date');

    const dialog = page.getByRole('dialog');
    const calendarGrid = dialog.locator('.react-aria-CalendarGrid');
    await expect(calendarGrid).toBeVisible();

    // The calendar is horizontally centered in the modal, not pinned to a side
    const dialogBox = await measure(dialog);
    const calendarGridBox = await measure(calendarGrid);
    const leftGap = calendarGridBox.x - dialogBox.x;
    const rightGap =
      dialogBox.x +
      dialogBox.width -
      (calendarGridBox.x + calendarGridBox.width);
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(2);

    // The calendar is fully visible even for months spanning six rows
    // (April 2017 relative to the pinned e2e date of January 2017)
    await dialog.getByRole('button', { name: 'Next month' }).click();
    await dialog.getByRole('button', { name: 'Next month' }).click();
    await dialog.getByRole('button', { name: 'Next month' }).click();
    await expect(dialog.locator('.calendar-header-title')).toHaveText(
      'April 2017',
    );

    const sixRowDialogBox = await measure(dialog);
    const sixRowGridBox = await measure(calendarGrid);
    expect(sixRowGridBox.y + sixRowGridBox.height).toBeLessThanOrEqual(
      sixRowDialogBox.y + sixRowDialogBox.height,
    );

    await expect(dialog).toMatchThemeScreenshots();

    // On a wide screen the modal keeps a bounded width instead of
    // stretching to fit the 100%-wide calendar grid
    await page.setViewportSize({ width: 2560, height: 1080 });
    const wideDialogBox = await measure(dialog);
    expect(wideDialogBox.width).toBeLessThanOrEqual(700);
  });

  test('shift-click range selection skips hidden reconciled transactions', async () => {
    accountPage = await navigation.createAccount({
      name: 'Range Select',
      offBudget: false,
      balance: 0,
    });
    await accountPage.waitFor();

    // Newest transactions are shown first, so the rows read
    // 'range-three' through 'range-one' from top to bottom.
    for (const note of ['one', 'two', 'three']) {
      await accountPage.createSingleTransaction({
        payee: '',
        notes: `range-${note}`,
        debit: '10.00',
      });
      await expect(
        accountPage.transactionTableRow.filter({ hasText: `range-${note}` }),
      ).toBeVisible();
    }

    // Mark the middle transaction as cleared and lock it via
    // reconciliation so it becomes reconciled.
    await accountPage.transactionTableRow
      .filter({ hasText: 'range-two' })
      .getByTestId('cleared')
      .click();

    await page.getByRole('button', { name: 'Reconcile' }).click();
    // The reconciliation amount is pre-filled with the cleared balance,
    // so submitting right away results in a zero difference.
    const reconcilePopover = page.locator('[data-popover]');
    await reconcilePopover.getByRole('textbox').waitFor();
    await reconcilePopover.getByRole('button', { name: 'Reconcile' }).click();
    await page.getByRole('button', { name: 'Lock transactions' }).click();

    // Showing the running balance keeps reconciled transactions loaded
    // even when they are hidden; they must still be excluded from
    // range selection.
    await accountPage.setTransactionColumnVisibility('balance', true);
    await accountPage.accountMenuButton.click();
    await page
      .getByRole('button', { name: 'Hide reconciled transactions' })
      .click();

    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'range-two' }),
    ).not.toBeVisible();

    // Shift-click from the first to the last visible transaction.
    await accountPage.transactionTableRow
      .filter({ hasText: 'range-three' })
      .getByTestId('select')
      .click();
    await accountPage.transactionTableRow
      .filter({ hasText: 'range-one' })
      .getByTestId('select')
      .click({ modifiers: ['Shift'] });

    // Only the two visible transactions should be selected — not the
    // hidden reconciled one in between.
    await expect(accountPage.selectButton).toHaveText('2 transactions');
  });

  test('keeps the search applied after toggling reconciled transactions', async () => {
    accountPage = await navigation.createAccount({
      name: 'Search Toggle',
      offBudget: false,
      balance: 0,
    });
    await accountPage.waitFor();

    for (const note of ['search-match', 'search-other']) {
      await accountPage.createSingleTransaction({
        payee: '',
        notes: note,
        debit: '10.00',
      });
    }

    await page.getByPlaceholder('Search').fill('search-match');
    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'search-other' }),
    ).not.toBeVisible();

    await accountPage.accountMenuButton.click();
    await page
      .getByRole('button', { name: /(Hide|Show) reconciled transactions/ })
      .click();

    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'search-match' }),
    ).toBeVisible();
    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'search-other' }),
    ).not.toBeVisible();
  });

  test('keeps the filter applied after toggling reconciled transactions', async () => {
    accountPage = await navigation.createAccount({
      name: 'Filter Toggle',
      offBudget: false,
      balance: 0,
    });
    await accountPage.waitFor();

    for (const note of ['filter-match', 'filter-other']) {
      await accountPage.createSingleTransaction({
        payee: '',
        notes: note,
        debit: '10.00',
      });
    }

    await accountPage.filterByNote('filter-match');
    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'filter-other' }),
    ).not.toBeVisible();

    await accountPage.accountMenuButton.click();
    await page
      .getByRole('button', { name: /(Hide|Show) reconciled transactions/ })
      .click();

    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'filter-match' }),
    ).toBeVisible();
    await expect(
      accountPage.transactionTableRow.filter({ hasText: 'filter-other' }),
    ).not.toBeVisible();
  });

  test('keeps unreconciled transactions after sorting with hidden reconciled ones', async () => {
    accountPage = await navigation.createAccount({
      name: 'Sort Hidden Reconciled',
      offBudget: false,
      balance: 0,
    });
    await accountPage.waitFor();

    async function importRows(rows: string[]) {
      const fileChooserPromise = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Import' }).click();
      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles({
        name: 'transactions.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          ['Date,Payee,Notes,Category,Amount', ...rows].join('\n'),
        ),
      });
      const importButton = page.getByRole('button', {
        name: /Import \d+ transactions?/,
      });
      await importButton.click();
      await expect(importButton).not.toBeVisible();
    }

    // More reconciled transactions than a single page of results (150),
    // all older than the unreconciled one, so sorting by oldest first
    // fills the first page with hidden transactions only.
    await importRows(
      Array.from(
        { length: 160 },
        (_, i) =>
          `2024-01-${String((i % 28) + 1).padStart(2, '0')},Old ${i},,,-1.00`,
      ),
    );

    await page.getByRole('button', { name: 'Reconcile' }).click();
    const reconcilePopover = page.locator('[data-popover]');
    await reconcilePopover.getByRole('textbox').waitFor();
    await reconcilePopover.getByRole('button', { name: 'Reconcile' }).click();
    await page.getByRole('button', { name: 'Lock transactions' }).click();

    await importRows(['2024-06-01,Recent,not-reconciled,,-10.00']);

    await accountPage.setTransactionColumnVisibility('balance', true);
    await accountPage.accountMenuButton.click();
    await page
      .getByRole('button', { name: 'Hide reconciled transactions' })
      .click();

    const unreconciled = accountPage.transactionTableRow.filter({
      hasText: 'not-reconciled',
    });
    await expect(unreconciled).toBeVisible();

    // Each click toggles the order: newest first, oldest first, then
    // newest first again.
    const dateHeader = page.getByRole('button', { name: 'Date', exact: true });
    await dateHeader.click();
    await dateHeader.click();

    await expect(unreconciled).toBeVisible();

    await dateHeader.click();

    // The running balance still counts the hidden reconciled transactions.
    await expect(unreconciled.getByTestId('balance')).toHaveText('-170.00');
  });

  test('opens the other side of a transfer from its arrow', async () => {
    accountPage = await navigation.goToAccountPage('Bank of America');
    await accountPage.createSingleTransaction({
      payee: 'Ally Savings',
      notes: 'Transfer to point out',
      debit: '12.34',
    });

    await accountPage.transactionTableRow
      .filter({ hasText: 'Transfer to point out' })
      .getByTestId('transfer-icon')
      .click();

    await expect(accountPage.accountName).toHaveText('Ally Savings');
    const otherSide = accountPage.transactionTableRow.filter({
      hasText: 'Transfer to point out',
    });
    await expect(otherSide).toHaveAttribute('data-pulse', 'true');
    await expect(otherSide).toBeInViewport();
    // The row is pointed out for a while only
    await expect(otherSide).not.toHaveAttribute('data-pulse');
  });

  test('opens the other side of a transfer older than the first loaded page', async () => {
    await page.evaluate(async () => {
      const $send = (
        window as unknown as {
          $send: <T>(type: string, args?: unknown) => Promise<T>;
        }
      ).$send;
      const accounts =
        await $send<{ id: string; name: string }[]>('accounts-get');
      const payees =
        await $send<{ id: string; transfer_acct: string | null }[]>(
          'payees-get',
        );
      const bankOfAmerica = accounts.find(a => a.name === 'Bank of America');
      const allySavings = accounts.find(a => a.name === 'Ally Savings');
      const allySavingsPayee = payees.find(
        p => p.transfer_acct === allySavings?.id,
      );
      if (!bankOfAmerica || !allySavings || !allySavingsPayee) {
        throw new Error('Missing test accounts');
      }

      // More newer transactions in Ally Savings than an account loads at
      // first, so the other side of the transfer is only on a later page
      await $send('transactions-batch-update', {
        added: Array.from({ length: 200 }, () => ({
          id: crypto.randomUUID(),
          account: allySavings.id,
          date: '2001-01-01',
          amount: -100,
        })),
      });
      await $send('transaction-add', {
        id: crypto.randomUUID(),
        account: bankOfAmerica.id,
        date: '2000-01-01',
        amount: -1234,
        payee: allySavingsPayee.id,
        notes: 'Old transfer to point out',
      });
    });

    accountPage = await navigation.goToAccountPage('Bank of America');
    await page.getByPlaceholder('Search').fill('Old transfer to point out');
    await accountPage.transactionTableRow
      .filter({ hasText: 'Old transfer to point out' })
      .getByTestId('transfer-icon')
      .click();

    await expect(accountPage.accountName).toHaveText('Ally Savings');
    const otherSide = accountPage.transactionTableRow.filter({
      hasText: 'Old transfer to point out',
    });
    await expect(otherSide).toHaveAttribute('data-pulse', 'true');
    await expect(otherSide).toBeInViewport();
  });

  test.describe('On Budget Accounts', () => {
    // Reset filters
    test.afterEach(async () => {
      await accountPage.removeFilter(0);
    });

    test('creates a transfer from two existing transactions', async () => {
      accountPage = await navigation.goToAccountPage('On budget');
      await accountPage.waitFor();

      await expect(accountPage.accountName).toHaveText('On Budget Accounts');

      await accountPage.filterByNote('Test Acc Transfer');

      await accountPage.createSingleTransaction({
        account: 'Ally Savings',
        payee: '',
        notes: 'Test Acc Transfer',
        category: 'Food',
        debit: '34.56',
      });

      await accountPage.createSingleTransaction({
        account: 'HSBC',
        payee: '',
        notes: 'Test Acc Transfer',
        category: 'Food',
        credit: '34.56',
      });

      // Wait for both newly created transactions to actually be in the
      // transaction list before selecting them. A bare waitForTimeout(100)
      // here is not enough under parallel CI load: the second
      // createSingleTransaction's row may still be mounting when the
      // selection clicks land, so the selection doesn't stick and the
      // 'Make transfer' button (rendered only when items are selected)
      // never appears.
      await expect(accountPage.getNthTransaction(1).payee).toBeVisible();

      await accountPage.selectNthTransaction(0);
      await accountPage.selectNthTransaction(1);
      await accountPage.clickSelectAction('Make transfer');

      let transaction = accountPage.getNthTransaction(0);
      await expect(transaction.payee).toHaveText('Ally Savings');
      await expect(transaction.category).toHaveText('Transfer');
      await expect(transaction.credit).toHaveText('34.56');
      await expect(transaction.account).toHaveText('HSBC');

      transaction = accountPage.getNthTransaction(1);
      await expect(transaction.payee).toHaveText('HSBC');
      await expect(transaction.category).toHaveText('Transfer');
      await expect(transaction.debit).toHaveText('34.56');
      await expect(transaction.account).toHaveText('Ally Savings');
    });
  });

  test.describe('Import Transactions', () => {
    test.beforeEach(async () => {
      accountPage = await navigation.createAccount({
        name: 'CSV import',
        offBudget: false,
        balance: 0,
      });
      await accountPage.waitFor();
    });

    async function importCsv(screenshot = false) {
      const fileChooserPromise = page.waitForEvent('filechooser');
      await accountPage.page.getByRole('button', { name: 'Import' }).click();

      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles(join(__dirname, 'data/test.csv'));

      const importButton = accountPage.page.getByRole('button', {
        name: /Import \d+ transactions/,
      });

      await importButton.waitFor({ state: 'visible' });

      if (screenshot) await expect(page).toMatchThemeScreenshots();

      await importButton.click();

      await expect(importButton).not.toBeVisible();
    }

    test('imports transactions from a CSV file', async () => {
      await importCsv(true);
    });

    test('preserves QIF categories in preview and imported transactions', async () => {
      const fileChooserPromise = page.waitForEvent('filechooser');
      await accountPage.page.getByRole('button', { name: 'Import' }).click();

      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles(join(__dirname, 'data/qif-categories.qif'));

      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('Food', { exact: true })).toBeVisible();
      await expect(dialog.getByText('Income', { exact: true })).toBeVisible();

      await dialog
        .getByRole('button', { name: 'Import 2 transactions' })
        .click();

      const expense = accountPage.transactionTableRow.filter({
        hasText: 'QIF Cafe',
      });
      const income = accountPage.transactionTableRow.filter({
        hasText: 'QIF Salary',
      });
      await expect(expense.getByTestId('category')).toHaveText('Food');
      await expect(income.getByTestId('category')).toHaveText('Income');
    });

    test('import csv file twice', async () => {
      await importCsv(false);

      const fileChooserPromise = page.waitForEvent('filechooser');
      await accountPage.page.getByRole('button', { name: 'Import' }).click();

      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles(join(__dirname, 'data/test.csv'));

      const importButton = accountPage.page.getByRole('button', {
        name: /Import \d+ transactions/,
      });

      await importButton.waitFor({ state: 'visible' });

      await expect(page).toMatchThemeScreenshots();

      await expect(importButton).toBeDisabled();
      expect(await importButton.innerText()).toMatch(/Import 0 transactions/);

      await accountPage.page.getByRole('button', { name: 'Close' }).click();

      await expect(importButton).not.toBeVisible();
    });

    test('imports a new transaction when an unchecked match has the same amount', async () => {
      async function openCsv(content: string) {
        const fileChooserPromise = page.waitForEvent('filechooser');
        await accountPage.page.getByRole('button', { name: 'Import' }).click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
          name: 'same-amount.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(content),
        });
        return page.getByRole('dialog');
      }

      let dialog = await openCsv(
        'Date,Payee,Notes,Amount\n2024-08-02,Netflix,,-8.99\n',
      );
      await dialog
        .getByRole('button', { name: 'Import 1 transactions' })
        .click();
      await expect(dialog).not.toBeVisible();

      // Netflix matches the existing transaction; Corner Coffee is new.
      dialog = await openCsv(
        'Date,Payee,Notes,Amount\n' +
          '2024-08-02,Netflix,Subscription,-8.99\n' +
          '2024-07-31,Corner Coffee,Latte,-8.99\n',
      );
      await expect(dialog.getByText('Corner Coffee')).toBeVisible();

      // Uncheck the Netflix row: merge -> import as new -> skip
      const netflixCheckbox = dialog
        .getByTestId('row')
        .filter({ hasText: 'Netflix' })
        .getByRole('checkbox');
      await netflixCheckbox.click();
      await netflixCheckbox.click();
      await dialog
        .getByRole('button', { name: 'Import 1 transactions' })
        .click();
      await expect(dialog).not.toBeVisible();

      await expect(
        accountPage.transactionTableRow.filter({ hasText: 'Corner Coffee' }),
      ).toBeVisible();
      await expect(
        accountPage.transactionTableRow.filter({ hasText: 'Subscription' }),
      ).toHaveCount(0);
    });

    test('import notes checkbox is not shown for CSV files', async () => {
      const fileChooserPromise = page.waitForEvent('filechooser');
      await accountPage.page.getByRole('button', { name: 'Import' }).click();

      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles(join(__dirname, 'data/test.csv'));

      // Verify the import notes checkbox is not visible for CSV files
      const importNotesCheckbox = page.getByRole('checkbox', {
        name: 'Import notes from file',
      });
      await expect(importNotesCheckbox).not.toBeVisible();

      // Import the transactions
      const importButton = page.getByRole('button', {
        name: /Import \d+ transactions/,
      });
      await importButton.click();

      // Verify the transactions were imported
      await expect(importButton).not.toBeVisible();
    });
  });
});
