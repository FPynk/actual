import {
  normalizeReceiptText,
  redactReceiptSensitiveNumbers,
} from '#shared/receipts';

const eventKinds = [
  'order',
  'shipment',
  'delivery',
  'refund',
  'charge',
] as const;
const completeness = ['complete', 'partial', 'unknown'] as const;
const amountBases = [
  'explicit-charge',
  'shipment',
  'order',
  'derived',
  'unknown',
] as const;
const detailLevels = ['summary', 'itemized'] as const;
const sourceKinds = ['email', 'export'] as const;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const identifierPattern = /^[a-z0-9_.:-]+$/i;
const fingerprintPattern = /^[a-f0-9]{64}$/i;
const dayMilliseconds = 86_400_000;
const maximumChargeMinorUnits = 1_000_000_000_000;

export type AmazonEvidenceProduct = {
  id: string;
  title: string;
  quantity: number | null;
  unitAmount: number | null;
  extendedAmount: number | null;
  detailLevel: (typeof detailLevels)[number];
};

export type AmazonEvidenceDraft = {
  sourceKind: (typeof sourceKinds)[number];
  sourceKey: string;
  marketplace: string | null;
  orderId: string | null;
  shipmentId: string | null;
  eventKind: (typeof eventKinds)[number];
  messageDate: string | null;
  orderDate: string | null;
  shipDate: string | null;
  refundDate: string | null;
  currency: string | null;
  chargeAmount: number | null;
  amountBasis: (typeof amountBases)[number];
  scopeCompleteness: (typeof completeness)[number];
  products: readonly AmazonEvidenceProduct[];
  warnings: readonly string[];
  sourceFingerprints: readonly string[];
  provenance?: { snapshotId: string; coverage: (typeof completeness)[number] };
};

export type AmazonEvidence = AmazonEvidenceDraft & {
  id: string;
  importProfile: string;
  revision: number;
  fingerprint: string;
  tombstone: boolean;
};

export type AmazonImportResult = {
  drafts: AmazonEvidenceDraft[];
  errors: { message: string; file?: string; row?: number }[];
  duplicates: { sourceKey: string; file?: string; row?: number }[];
  warnings: string[];
};

export type AmazonEvidenceCorrection = { amount: number; currency: string };

export type AmazonEvidenceLink = {
  id: string;
  evidenceId: string;
  transactionId: string;
  sourceRevision: number;
  sourceFingerprint: string;
  targetFingerprint: string;
  productIds: readonly string[] | null;
  acknowledgedMissingAmount: boolean;
  correction: AmazonEvidenceCorrection | null;
};

export type AmazonEvidenceEntry = {
  evidence: AmazonEvidence;
  link: {
    status: 'unlinked' | 'confirmed' | 'needs-review' | 'conflict';
    fingerprint: string | null;
    confirmations: readonly AmazonEvidenceLink[];
    targets: readonly AmazonEvidenceCandidateTarget[];
  };
};

export type AmazonEvidenceCandidateTarget = {
  transactionId: string;
  accountId: string;
  accountName: string;
  date: string;
  amount: number;
  currency: string;
  payee: string | null;
  fingerprint: string;
};

export type AmazonEvidenceMatch = AmazonEvidenceCandidateTarget & {
  confidence: 'suggested' | 'manual';
  reasons: readonly (
    | 'exact-amount'
    | 'near-event-date'
    | 'amazon-merchant'
    | 'missing-amount'
    | 'missing-date'
    | 'unknown-currency'
    | 'manual-search'
  )[];
};

export type AmazonEvidenceMatchScope = {
  accountIds?: readonly string[];
  startDate?: string;
  endDate?: string;
};

export type AmazonEvidenceResolvedMatchScope = {
  accountIds?: readonly string[];
  startDate: string;
  endDate: string;
  manualSearch: boolean;
};

export const defaultAmazonImportProfile = 'Personal Amazon';
export const maximumAmazonEvidenceBatchSize = 100;
export const amazonEvidenceMatchWindowDays = 14;

function invalidAmazonEvidence(): never {
  throw new Error('Invalid normalized Amazon evidence.');
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidAmazonEvidence();
  }
  return value as Record<string, unknown>;
}

function normalizedText(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit * 2) {
    invalidAmazonEvidence();
  }
  const normalized = normalizeReceiptText(value);
  if (!normalized || normalized.length > limit) invalidAmazonEvidence();
  return normalized;
}

function redactEvidenceText(value: unknown, limit: number): string {
  return redactReceiptSensitiveNumbers(
    normalizedText(value, limit)
      .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[redacted link]')
      .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[redacted email]')
      .replace(
        /\b(?:ending in|last (?:four|4))\s*[:#-]?\s*\d{4}\b/gi,
        '[redacted payment detail]',
      ),
  );
}

function identifier(value: unknown, limit: number): string {
  const text = normalizedText(value, limit);
  if (!identifierPattern.test(text)) invalidAmazonEvidence();
  return text;
}

function nullableIdentifier(value: unknown, limit: number): string | null {
  return value === null ? null : identifier(value, limit);
}

function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find(choice => choice === value) ?? invalidAmazonEvidence();
}

function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) invalidAmazonEvidence();
  return value;
}

export function isAmazonEvidenceDate(value: unknown): value is string {
  if (typeof value !== 'string' || !datePattern.test(value)) return false;
  const parsed = Date.parse(value);
  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === value
  );
}

function date(value: unknown, allowTimestamp = false): string | null {
  if (value === null) return null;
  if (isAmazonEvidenceDate(value)) return value;
  if (
    allowTimestamp &&
    typeof value === 'string' &&
    timestampPattern.test(value) &&
    isAmazonEvidenceDate(value.slice(0, 10)) &&
    Number.isFinite(Date.parse(value))
  ) {
    return value;
  }
  return invalidAmazonEvidence();
}

function currency(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value)) {
    invalidAmazonEvidence();
  }
  return value.toUpperCase();
}

function minorUnits(value: unknown, minimum: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximumChargeMinorUnits
  ) {
    invalidAmazonEvidence();
  }
  return value === 0 ? 0 : value;
}

function product(value: unknown): AmazonEvidenceProduct {
  const item = object(value);
  const quantity = item.quantity === null ? null : minorUnits(item.quantity, 1);
  if (quantity !== null && quantity > 1_000_000) invalidAmazonEvidence();
  return {
    id: identifier(item.id, 128),
    title: redactEvidenceText(item.title, 512),
    quantity,
    unitAmount:
      item.unitAmount === null ? null : minorUnits(item.unitAmount, 0),
    extendedAmount:
      item.extendedAmount === null ? null : minorUnits(item.extendedAmount, 0),
    detailLevel: oneOf(item.detailLevel, detailLevels),
  };
}

export function validateAmazonEvidenceDraft(
  value: unknown,
): AmazonEvidenceDraft {
  const draft = object(value);
  const eventKind = oneOf(draft.eventKind, eventKinds);
  const amountBasis = oneOf(draft.amountBasis, amountBases);
  const scopeCompleteness = oneOf(draft.scopeCompleteness, completeness);
  const chargeAmount =
    draft.chargeAmount === null
      ? null
      : minorUnits(draft.chargeAmount, -maximumChargeMinorUnits);
  const products = array(draft.products, 150).map(product);
  if (new Set(products.map(item => item.id)).size !== products.length) {
    invalidAmazonEvidence();
  }
  products.sort((left, right) =>
    left.id < right.id ? -1 : left.id === right.id ? 0 : 1,
  );
  const sourceFingerprints = [
    ...new Set(
      array(draft.sourceFingerprints, 32).map(value => {
        if (typeof value !== 'string' || !fingerprintPattern.test(value)) {
          invalidAmazonEvidence();
        }
        return value.toLowerCase();
      }),
    ),
  ].sort();
  const observedCurrency =
    draft.currency === null ? null : currency(draft.currency);
  if (
    sourceFingerprints.length === 0 ||
    (chargeAmount !== null &&
      (eventKind === 'delivery' ||
        amountBasis === 'unknown' ||
        !amazonEvidenceDirectionMatches(eventKind, chargeAmount))) ||
    (scopeCompleteness === 'complete' &&
      (chargeAmount === null ||
        observedCurrency === null ||
        amountBasis === 'derived' ||
        products.length === 0 ||
        products.some(
          item =>
            item.detailLevel !== 'itemized' ||
            item.quantity === null ||
            item.extendedAmount === null,
        )))
  ) {
    invalidAmazonEvidence();
  }

  const provenance =
    draft.provenance === undefined ? undefined : object(draft.provenance);
  const result: AmazonEvidenceDraft = {
    sourceKind: oneOf(draft.sourceKind, sourceKinds),
    sourceKey: identifier(draft.sourceKey, 256),
    marketplace:
      nullableIdentifier(draft.marketplace, 64)?.toLowerCase() ?? null,
    orderId: nullableIdentifier(draft.orderId, 128),
    shipmentId: nullableIdentifier(draft.shipmentId, 128),
    eventKind,
    messageDate: date(draft.messageDate, true),
    orderDate: date(draft.orderDate),
    shipDate: date(draft.shipDate),
    refundDate: date(draft.refundDate),
    currency: observedCurrency,
    chargeAmount,
    amountBasis,
    scopeCompleteness,
    products,
    warnings: [
      ...new Set(
        array(draft.warnings, 32).map(value => redactEvidenceText(value, 256)),
      ),
    ].sort(),
    sourceFingerprints,
    ...(provenance && {
      provenance: {
        snapshotId: identifier(provenance.snapshotId, 128),
        coverage: oneOf(provenance.coverage, completeness),
      },
    }),
  };
  if (new TextEncoder().encode(JSON.stringify(result)).length > 64 * 1024) {
    invalidAmazonEvidence();
  }
  return result;
}

export function validateAmazonImportProfile(value: unknown): string {
  return redactEvidenceText(value, 80);
}

export function validateAmazonEvidenceCorrection(
  value: unknown,
): AmazonEvidenceCorrection {
  const correction = object(value);
  return {
    amount: minorUnits(correction.amount, -maximumChargeMinorUnits),
    currency: currency(correction.currency),
  };
}

export async function fingerprintAmazonEvidenceValue(
  value: unknown,
): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function daysBetween(left: string, right: string): number {
  return Math.abs(Date.parse(left) - Date.parse(right)) / dayMilliseconds;
}

function shiftDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * dayMilliseconds)
    .toISOString()
    .slice(0, 10);
}

function relevantEventDate(evidence: AmazonEvidenceDraft): string | null {
  const localMessageDay = evidence.messageDate?.slice(0, 10) ?? null;
  if (evidence.eventKind === 'refund') {
    return evidence.refundDate ?? localMessageDay;
  }
  if (evidence.eventKind === 'shipment' || evidence.eventKind === 'delivery') {
    return evidence.shipDate ?? localMessageDay;
  }
  return evidence.orderDate ?? localMessageDay;
}

export function resolveAmazonEvidenceMatchScope(
  evidence: AmazonEvidenceDraft,
  scope: AmazonEvidenceMatchScope | undefined,
  today: string,
): AmazonEvidenceResolvedMatchScope {
  const eventDate = relevantEventDate(evidence);
  const startDate =
    scope?.startDate ??
    (eventDate
      ? shiftDays(eventDate, -amazonEvidenceMatchWindowDays)
      : shiftDays(today, -89));
  const endDate =
    scope?.endDate ??
    (eventDate ? shiftDays(eventDate, amazonEvidenceMatchWindowDays) : today);
  const accountIds = scope?.accountIds;
  if (
    !isAmazonEvidenceDate(startDate) ||
    !isAmazonEvidenceDate(endDate) ||
    startDate > endDate ||
    daysBetween(startDate, endDate) > 366 ||
    (accountIds !== undefined &&
      (!Array.isArray(accountIds) ||
        accountIds.length > 100 ||
        accountIds.some(
          id => typeof id !== 'string' || !id || id.length > 128,
        )))
  ) {
    throw new Error('Invalid Amazon transaction search scope.');
  }
  return {
    startDate,
    endDate,
    accountIds,
    manualSearch: Boolean(scope?.startDate || scope?.endDate || accountIds),
  };
}

function amazonEvidenceDirectionMatches(
  eventKind: AmazonEvidenceDraft['eventKind'],
  amount: number,
): boolean {
  return eventKind === 'refund' ? amount > 0 : amount < 0;
}

export function amazonEvidencePaymentMatches(
  evidence: AmazonEvidenceDraft,
  target: AmazonEvidenceCandidateTarget,
  correction?: AmazonEvidenceCorrection | null,
): boolean {
  const amount = evidence.chargeAmount ?? correction?.amount ?? null;
  const currency = evidence.currency ?? correction?.currency ?? null;
  return (
    amazonEvidenceDirectionMatches(evidence.eventKind, target.amount) &&
    (amount === null || amount === target.amount) &&
    (currency === null || currency === target.currency) &&
    (!correction ||
      ((evidence.chargeAmount === null ||
        evidence.chargeAmount === correction.amount) &&
        (evidence.currency === null ||
          evidence.currency === correction.currency)))
  );
}

export function suggestAmazonEvidenceMatches(
  evidence: AmazonEvidenceDraft,
  transactions: readonly (AmazonEvidenceCandidateTarget & {
    importedPayee: string | null;
  })[],
  scope: AmazonEvidenceResolvedMatchScope,
): AmazonEvidenceMatch[] {
  const eventDate = relevantEventDate(evidence);
  const accountIds = scope.accountIds ? new Set(scope.accountIds) : null;
  const matches: AmazonEvidenceMatch[] = [];
  for (const { importedPayee, ...target } of transactions) {
    if (
      target.date < scope.startDate ||
      target.date > scope.endDate ||
      (accountIds && !accountIds.has(target.accountId)) ||
      !amazonEvidencePaymentMatches(evidence, target)
    ) {
      continue;
    }
    const amazonMerchant = /\b(?:amazon|amzn|audible)/i.test(
      `${target.payee ?? ''} ${importedPayee ?? ''}`,
    );
    if (!amazonMerchant && !scope.manualSearch) continue;
    const nearby =
      eventDate !== null &&
      daysBetween(eventDate, target.date) <= amazonEvidenceMatchWindowDays;
    const reasons: AmazonEvidenceMatch['reasons'][number][] = [
      evidence.chargeAmount === null ? 'missing-amount' : 'exact-amount',
    ];
    if (nearby) reasons.push('near-event-date');
    if (!eventDate) reasons.push('missing-date');
    if (!evidence.currency) reasons.push('unknown-currency');
    if (amazonMerchant) reasons.push('amazon-merchant');
    if (scope.manualSearch) reasons.push('manual-search');
    matches.push({ ...target, confidence: 'manual', reasons });
  }
  if (
    matches.length === 1 &&
    evidence.chargeAmount !== null &&
    evidence.currency !== null
  ) {
    const [onlyMatch] = matches;
    if (
      onlyMatch?.reasons.includes('amazon-merchant') &&
      onlyMatch.reasons.includes('near-event-date')
    ) {
      onlyMatch.confidence = 'suggested';
    }
  }
  return matches.sort(
    (left, right) =>
      right.date.localeCompare(left.date) ||
      left.transactionId.localeCompare(right.transactionId),
  );
}
