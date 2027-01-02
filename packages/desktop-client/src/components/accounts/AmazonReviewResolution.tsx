import { useState } from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';
import { getDecimalPlaces } from '@actual-app/core/shared/currencies';

import type { AmazonReviewOption, AmazonReviewRow } from './amazon-matcher';
import { amazonReviewProductText } from './amazon-review-product-text';

export function AmazonReviewResolution({
  row,
  selected,
  isReserved,
  onChoose,
}: {
  row: AmazonReviewRow;
  selected?: AmazonReviewOption;
  isReserved: (option: AmazonReviewOption) => boolean;
  onChoose: (option?: AmazonReviewOption, approvedMismatch?: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [warning, setWarning] = useState<AmazonReviewOption>();
  const [searchAllOrders, setSearchAllOrders] = useState(false);
  const format = (amount: number) => {
    const decimalPlaces = getDecimalPlaces(row.currency);
    const displayedPlaces =
      amount % 100 !== 0 ? Math.max(2, decimalPlaces) : decimalPlaces;
    return new Intl.NumberFormat(i18n.resolvedLanguage, {
      style: 'currency',
      currency: row.currency,
      minimumFractionDigits: displayedPlaces,
      maximumFractionDigits: displayedPlaces,
    }).format(amount / 100);
  };

  const attached = row.attachment;
  if (row.status === 'previously-attached') {
    if (!attached || attached.status === 'malformed') {
      return (
        <p>
          <Trans>
            Amazon note boundaries are invalid or ambiguous; replacement is
            unavailable.
          </Trans>
        </p>
      );
    }
    if (attached.status === 'identical') {
      return (
        <p>
          <Trans>Already attached</Trans>
        </p>
      );
    }
    if (attached.status === 'unavailable') {
      return (
        <p>
          <Trans>No comparable details were found in this export.</Trans>
        </p>
      );
    }
    return (
      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <strong>
              <Trans>Currently in Notes</Trans>
            </strong>
            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {attached.current}
            </pre>
          </div>
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <strong>
              <Trans>Proposed details</Trans>
            </strong>
            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {attached.proposed}
            </pre>
          </div>
        </div>
        <p>
          <Trans>
            Edits inside the Amazon markers will be overwritten. Your notes
            outside those markers will remain unchanged.
          </Trans>
        </p>
        <Button onPress={() => onChoose()}>
          <Trans>Keep original</Trans>
        </Button>{' '}
        <Button
          isDisabled={!attached.option || isReserved(attached.option)}
          onPress={() => {
            if (
              attached.option &&
              Math.abs(row.amount) !== attached.option.amount
            ) {
              setWarning(attached.option);
            } else {
              onChoose(attached.option);
            }
          }}
        >
          <Trans>Replace Amazon details</Trans>
        </Button>
        {selected && (
          <p>
            <Trans>Replacement selected; nothing has been saved.</Trans>
          </p>
        )}
        {warning && (
          <ModalOverlay
            isOpen
            onOpenChange={isOpen => {
              if (!isOpen) setWarning(undefined);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 3000,
              display: 'grid',
              placeItems: 'center',
              backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
            }}
          >
            <Modal isDismissable>
              <Dialog
                aria-label={t('Amounts do not match')}
                style={{
                  backgroundColor: theme.modalBackground,
                  color: theme.pageText,
                  borderRadius: 8,
                  padding: 20,
                  maxWidth: 'min(480px, 90vw)',
                }}
              >
                <h2>
                  <Trans>Amounts do not match</Trans>
                </h2>
                <p>
                  {t('Amazon order: {{amount}}', {
                    amount: format(warning.amount),
                  })}
                </p>
                <p>
                  {t('Bank charge: {{amount}}', {
                    amount: format(Math.abs(row.amount)),
                  })}
                </p>
                <p>
                  {t('Difference: {{amount}}', {
                    amount: format(
                      Math.abs(Math.abs(row.amount) - warning.amount),
                    ),
                  })}
                </p>
                <p>
                  <Trans>
                    Only Notes would change after confirmation. The bank charge
                    stays unchanged.
                  </Trans>
                </p>
                <Button onPress={() => setWarning(undefined)}>
                  <Trans>Cancel</Trans>
                </Button>{' '}
                <Button
                  variant="primary"
                  isDisabled={isReserved(warning)}
                  onPress={() => {
                    onChoose(warning, true);
                    setWarning(undefined);
                  }}
                >
                  <Trans>Use this order anyway</Trans>
                </Button>
              </Dialog>
            </Modal>
          </ModalOverlay>
        )}
      </div>
    );
  }

  const manual =
    (row.status === 'unmatched' ||
      row.status === 'matched' ||
      searchAllOrders) &&
    row.amount < 0;
  const options = manual ? (row.manualOptions ?? []) : row.options;
  if (!manual && row.status !== 'needs-review') return null;
  const available = options.filter(option =>
    [
      option.orderId,
      ...option.products,
      ...(option.unsegmentedProductText ?? []).flatMap(section => [
        section.before,
        section.after,
      ]),
    ].some(value =>
      value
        .toLocaleLowerCase(i18n.resolvedLanguage)
        .includes(
          manual ? query.trim().toLocaleLowerCase(i18n.resolvedLanguage) : '',
        ),
    ),
  );
  return (
    <div>
      <div style={{ display: 'grid', gap: 8, paddingBlock: 8 }}>
        {row.status === 'needs-review' && row.amount < 0 && (
          <Button onPress={() => setSearchAllOrders(value => !value)}>
            {searchAllOrders
              ? t('Show suggested options')
              : t('Search all Amazon orders')}
          </Button>
        )}
        {manual && (
          <input
            type="search"
            aria-label={t('Search imported Amazon orders')}
            placeholder={t('Order ID or product')}
            value={query}
            onChange={event => setQuery(event.currentTarget.value)}
          />
        )}
        {!available.length && (
          <p>
            <Trans>No available orders found.</Trans>
          </p>
        )}
        {!manual && (
          <p>
            <Trans>
              Select one option or leave unmatched. Nothing is saved yet.
            </Trans>
          </p>
        )}
        {available.map(option => {
          const key = `${option.kind}:${option.orderId}:${option.refundDate ?? option.date}:${option.amount}:${option.currency ?? ''}`;
          const reserved = isReserved(option);
          const distance = Math.abs(
            (Date.parse(row.date) - Date.parse(option.date)) / 86_400_000,
          );
          return (
            <div
              key={key}
              style={{
                border: `1px solid ${theme.tableBorder}`,
                borderRadius: 4,
                padding: 8,
              }}
            >
              <strong>
                {option.kind === 'refund' ? t('Refund') : t('Order')}{' '}
                {option.orderId}
              </strong>
              <div>
                {option.refundDate ?? option.date} · {format(option.amount)}
                {manual && Number.isFinite(distance)
                  ? ` · ${t('{{count}} days from order date', { count: distance })}`
                  : ''}
              </div>
              {option.qualifyingDate && (
                <div>
                  {t('Matching date: {{date}}', {
                    date: option.qualifyingDate,
                  })}
                </div>
              )}
              {option.kind === 'refund' && option.products.length > 0 && (
                <strong>
                  <Trans>Original order items</Trans>
                </strong>
              )}
              {option.unknownDestination && (
                <p>
                  <Trans>
                    Refund destination unknown. Confirm whether this was paid to
                    your card.
                  </Trans>
                </p>
              )}
              <ul style={{ marginBlock: 4, paddingInlineStart: 20 }}>
                {option.unsegmentedProductText && (
                  <li>
                    <Trans>
                      Product text includes a page break; item boundaries may be
                      unclear.
                    </Trans>
                  </li>
                )}
                {amazonReviewProductText(option).map((product, index) => (
                  <li key={`${index}:${product}`}>
                    {product}
                    {!option.unsegmentedProductText &&
                      option.lineTotals?.[index] && (
                        <span>
                          {' '}
                          · {option.lineTotals[index]}{' '}
                          {option.currency ?? row.currency}
                        </span>
                      )}
                  </li>
                ))}
              </ul>
              {reserved && (
                <p>
                  <Trans>Already selected for another transaction.</Trans>
                </p>
              )}
              {manual ? (
                <Button
                  isDisabled={reserved}
                  onPress={() => {
                    if (Math.abs(row.amount) !== option.amount) {
                      setWarning(option);
                    } else {
                      onChoose(option);
                    }
                  }}
                >
                  <Trans>Select</Trans>
                </Button>
              ) : (
                <label>
                  <input
                    type="radio"
                    name={`amazon-resolution-${row.id}`}
                    checked={selected === option}
                    disabled={reserved}
                    onChange={() =>
                      option.unknownDestination
                        ? setWarning(option)
                        : onChoose(option)
                    }
                  />{' '}
                  <Trans>Select this match</Trans>
                </label>
              )}
            </div>
          );
        })}
        <Button onPress={() => onChoose()}>
          <Trans>Leave unmatched</Trans>
        </Button>
      </div>
      {warning && (
        <ModalOverlay
          isOpen
          onOpenChange={isOpen => {
            if (!isOpen) setWarning(undefined);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            display: 'grid',
            placeItems: 'center',
            backgroundColor: `color-mix(in srgb, ${theme.pageBackground} 70%, transparent)`,
          }}
        >
          <Modal isDismissable>
            <Dialog
              aria-label={
                warning.unknownDestination
                  ? t('Confirm refund destination')
                  : t('Amounts do not match')
              }
              style={{
                backgroundColor: theme.modalBackground,
                color: theme.pageText,
                borderRadius: 8,
                padding: 20,
                maxWidth: 'min(480px, 90vw)',
              }}
            >
              <h2>
                {warning.unknownDestination ? (
                  <Trans>Confirm refund destination</Trans>
                ) : (
                  <Trans>Amounts do not match</Trans>
                )}
              </h2>
              {warning.unknownDestination ? (
                <p>
                  <Trans>
                    The export does not identify where this refund was sent.
                    Select it only if you want to match it to this deposit.
                  </Trans>
                </p>
              ) : (
                <>
                  <p>
                    {t('Amazon order: {{amount}}', {
                      amount: format(warning.amount),
                    })}
                  </p>
                  <p>
                    {t('Bank charge: {{amount}}', {
                      amount: format(Math.abs(row.amount)),
                    })}
                  </p>
                  <p>
                    {t('Difference: {{amount}}', {
                      amount: format(
                        Math.abs(Math.abs(row.amount) - warning.amount),
                      ),
                    })}
                  </p>
                  <p>
                    <Trans>
                      Only Notes would change after confirmation. The bank
                      charge stays unchanged.
                    </Trans>
                  </p>
                </>
              )}
              <Button onPress={() => setWarning(undefined)}>
                <Trans>Cancel</Trans>
              </Button>{' '}
              <Button
                variant="primary"
                isDisabled={isReserved(warning)}
                onPress={() => {
                  onChoose(warning, !warning.unknownDestination);
                  setWarning(undefined);
                }}
              >
                {warning.unknownDestination ? (
                  <Trans>Select refund</Trans>
                ) : (
                  <Trans>Use this order anyway</Trans>
                )}
              </Button>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </div>
  );
}
