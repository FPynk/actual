export type AmazonPdfTextItem = {
  text: string;
  x: number;
  y: number;
  height: number;
  width?: number;
};

type NormalizedTextItem = AmazonPdfTextItem & {
  startsWithSpace: boolean;
  endsWithSpace: boolean;
};

type UnsegmentedAmazonPdfProductText = {
  // Insertion indices among complete products; the before fragment defaults to the after slot.
  beforeProductIndex?: number;
  productIndex: number;
  before: string;
  after: string;
};

export type AmazonPdfOrderObservation = {
  orderId: string;
  date: string | null;
  total: string | null;
  products: string[];
} & (
  | {
      status: 'valid';
      unsegmentedProductText?: readonly UnsegmentedAmazonPdfProductText[];
    }
  | { status: 'invalid' | 'cancelled'; unsegmentedProductText?: never }
);

export class AmazonPdfLayoutError extends Error {
  constructor(
    message: string,
    readonly code?: 'ambiguous-header',
  ) {
    super(message);
  }
}

function ambiguousHeader() {
  return new AmazonPdfLayoutError(
    'An Amazon order header cannot be identified.',
    'ambiguous-header',
  );
}

const MAX_AMAZON_PDF_ITEMS_PER_SHEET = 4_000;
const PAGE_SEAM_BOTTOM_Y = 60;
const PAGE_SEAM_TOP_Y = 700;
const US_PRINT_PAGE_TOP_Y = 792;
const orderIdPattern = /^\d{3}-\d{7}-\d{7}$/;
const orderIdDigitShape = '000-0000000-0000000';
const orderIdEvidence = /\b\d{3}-\d{7}-\d{7}\b/;
const orderIdPrefixPattern = /^\d{1,3}(?:-\d{0,7}(?:-\d{0,6})?)?$/;
const rightHeaderIdPrefix = /^\d{3}-(?:\d{0,7}|\d{7}-\d{0,6})$/;
const orderIdLabel = 'order#';
const partialOrderIdLabel = /^(?:rder|der|er|r)#/;
const orderPlacedLabel = 'orderplaced';
const accountingLabels = ['cr', 'dr'];
const compactPurchaseControl = 'buyitagain';
const cancelledLabels = ['cancelled', 'canceled'];
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

type Header = {
  orderId: string;
  y: number;
  left: number;
  right: number;
  idLaneX: number;
  idEnd?: number;
  scale: number;
  totalLabelX?: number;
  date: string | null;
  total: string | null;
};

type HeaderToken = {
  start: AmazonPdfTextItem;
  runs: AmazonPdfTextItem[];
  text: string;
};

type PageEndProductFragment =
  | { x: number; text: string }
  | { row: readonly NormalizedTextItem[] };

type CollectedPageBreakText = UnsegmentedAmazonPdfProductText & {
  coveredProductCount: number;
};

type OpenOrder = {
  header: Header;
  cancelled: boolean;
  unresolvedProduct: boolean;
  products: string[];
  pageEndProductText?: PageEndProductFragment & { pageNumber: number };
  unsegmentedProductText: CollectedPageBreakText[];
};

function parseOrderDate(value: string) {
  const match = /^(\w+) (\d{1,2}), ([1-9]\d{3})$/.exec(value);
  if (!match) return null;
  const monthIndex = months.findIndex(
    month => month.toLowerCase() === match[1].toLowerCase(),
  );
  if (monthIndex < 0) return null;
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, monthIndex, day));
  if (date.getUTCDate() !== day || date.getUTCMonth() !== monthIndex) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

function parseOrderTotal(value: string) {
  const match = /^\$\s*(\d+|\d{1,3}(?:,\d{3})+)\.(\d{2})$/.exec(value);
  if (!match) return null;
  return `${match[1].replaceAll(',', '').replace(/^0+(?=\d)/, '')}.${match[2]}`;
}

function readHeaderValue(
  items: readonly NormalizedTextItem[],
  label: AmazonPdfTextItem,
  scale: number,
  lowerBound: number,
  right: number,
  parse: (text: string) => string | null,
) {
  const starts = items.filter(item => {
    const gap = label.y - item.y;
    return (
      item.y > lowerBound &&
      gap >= 4 * scale &&
      gap <= 14 * scale &&
      Math.abs(item.x - label.x) <= 4 * scale
    );
  });
  starts.sort((first, second) => first.x - second.x);
  const start = starts[0];
  if (!start) return null;
  const hasUnclaimedValueRuns = (
    runs: readonly NormalizedTextItem[],
    valueRight = right,
  ) =>
    items.some(
      item =>
        !runs.includes(item) &&
        item.y > lowerBound &&
        Math.abs(item.y - start.y) <= 2 * scale &&
        item.x >= start.x - 4 * scale &&
        item.x < valueRight,
    );
  const whole = parse(start.text);
  if (whole) {
    const dateEnd = start.x + (start.width ?? 48 * scale) + 8 * scale;
    if (
      parse === parseOrderDate &&
      (starts.length !== 1 ||
        hasUnclaimedValueRuns([start], Math.min(right, dateEnd)))
    ) {
      throw ambiguousHeader();
    }
    return starts.length === 1
      ? { value: whole, runs: [start], start, end: start }
      : null;
  }

  let text = start.text;
  let end = start;
  const runs = [start];
  for (const next of adjacentLineRuns(start, items, scale, right)) {
    const gap = textRunGap(end, next, scale);
    if (gap === null) break;
    const wordBoundary =
      end.endsWithSpace || next.startsWithSpace || gap > 0.5 * scale;
    text += `${wordBoundary ? ' ' : ''}${next.text}`;
    end = next;
    runs.push(next);
  }
  if (runs.length === 1 && starts.length === 1) return null;
  const value = parse(text);
  if (!value || hasUnclaimedValueRuns(runs)) {
    throw ambiguousHeader();
  }
  return { value, runs, start, end };
}

function findOrderTotal(
  items: readonly NormalizedTextItem[],
  label: AmazonPdfTextItem,
  scale: number,
  lowerBound: number,
  right: number,
) {
  const total = readHeaderValue(
    items,
    label,
    scale,
    lowerBound,
    Math.min(right, label.x + 60 * scale),
    parseOrderTotal,
  );
  if (!total) return null;
  const { start, end, runs } = total;
  const neighbors = items.filter(
    item =>
      !runs.includes(item) &&
      item.y > lowerBound &&
      item.x < right &&
      Math.abs(item.y - start.y) <= 2 * scale,
  );
  const hasAmbiguousTotal = neighbors.some(item => {
    const text = item.text.replace(/\uFF0D/gu, '-');
    if (/^(?:[+\-−–—(]?\s*[$€£¥]\s*\d|\d+[.,]\d{2}$)/u.test(text)) {
      return true;
    }
    const gap =
      item.x < start.x
        ? start.x - item.x - (item.width ?? 0)
        : item.x - end.x - (end.width ?? 30 * scale);
    if (Math.abs(gap) > 10 * scale) return false;
    const accountingMarker = compactText(text);
    return (
      /^(?:[-−–—+()]|[\d.,]+)$/u.test(text) ||
      accountingLabels.includes(accountingMarker) ||
      (/^[cd]$/.test(accountingMarker) &&
        readExactLineLabel(item, neighbors, scale, right, accountingLabels) !==
          null)
    );
  });
  if (hasAmbiguousTotal && runs.length > 1) throw ambiguousHeader();
  return hasAmbiguousTotal ? null : total.value;
}

function hasUnclaimedHeaderValues(
  items: readonly AmazonPdfTextItem[],
  headers: readonly Header[],
) {
  const amounts = items.filter(item => parseOrderTotal(item.text) !== null);
  return items.some(item => {
    if (!parseOrderDate(item.text)) return false;
    const scale = item.height / 6;
    if (
      !amounts.some(
        amount =>
          amount.x - item.x > 12 * scale &&
          Math.abs(amount.y - item.y) <= 2 * scale,
      )
    ) {
      return false;
    }
    return !headers.some(header => {
      const gap = header.y - item.y;
      return (
        gap >= 4 * header.scale &&
        gap <= 14 * header.scale &&
        Math.abs(header.left - item.x) <= 4 * header.scale
      );
    });
  });
}

function hasUnclaimedSplitOrderId(
  items: readonly AmazonPdfTextItem[],
  claimedIdRuns: ReadonlySet<AmazonPdfTextItem>,
) {
  return items.some(start => {
    let id = start.text.replaceAll(' ', '');
    if (claimedIdRuns.has(start) || !orderIdPrefixPattern.test(id)) {
      return false;
    }

    // A split ID is enough evidence of an order boundary, not enough to accept a header.
    for (const next of adjacentLineRuns(
      start,
      items,
      start.height / 6,
      start.x + 14 * start.height,
    )) {
      if (claimedIdRuns.has(next)) break;
      id += next.text.replaceAll(' ', '');
      if (orderIdPattern.test(id)) return true;
      if (!orderIdPrefixPattern.test(id)) break;
    }
    return false;
  });
}

function hasDamagedRightHeader(
  items: readonly AmazonPdfTextItem[],
  claimedIdRuns: ReadonlySet<AmazonPdfTextItem>,
  headerColumns: readonly Header[],
) {
  const marker = 'order#';
  const isHeaderEvidence = (text: string) => {
    const id = text.replace(/^#/, '');
    return (
      text === 'order' ||
      /^#\d{0,3}-?$/.test(text) ||
      text.startsWith(marker) ||
      partialOrderIdLabel.test(text) ||
      rightHeaderIdPrefix.test(id) ||
      /^(?:\d{0,3}-\d{7}|\d{7})-\d{0,7}$/.test(id) ||
      /^\d{1,7}-\d{7}$/.test(id) ||
      /^\d{16,18}$/.test(id.replaceAll('-', ''))
    );
  };
  const isPossibleFragment = (text: string) =>
    marker.startsWith(text) ||
    text === '#' ||
    orderIdPrefixPattern.test(text.replace(/^#/, '')) ||
    /^(?:-\d{0,7}(?:-\d{0,7})?|\d{4,7}(?:-\d{0,7})?)$/.test(text);

  return items.some(start => {
    if (claimedIdRuns.has(start)) return false;
    const text = compactHeaderEvidence(start.text);
    const digitCount = text.replaceAll('-', '').length;
    const width = start.width;
    // Measured remnants can survive anywhere in the numeric ID field, not just at its end.
    if (
      digitCount &&
      orderIdDigitShape.includes(text.replace(/\d/g, '0')) &&
      width &&
      width > 0 &&
      Number.isFinite(width) &&
      headerColumns.some(({ idLaneX, idEnd, scale }) => {
        if (idEnd === undefined) return false;
        const dashWidth = (text.length - digitCount) * 1.65;
        const digitWidth = (width / scale - dashWidth) / digitCount;
        return (
          start.x >= Math.max(idLaneX + 18 * scale, idEnd - 54 * scale) &&
          start.x + width <= idEnd + 2 * scale &&
          Math.abs(start.height - 5.2 * scale) <= 0.65 * scale &&
          digitWidth >= 2.2 &&
          digitWidth <= 3.4
        );
      })
    ) {
      return true;
    }
    const inUpperHeaderArea =
      start.y >= PAGE_SEAM_TOP_Y && start.y <= US_PRINT_PAGE_TOP_Y;
    const possibleMiddleGroup = /^(?:\d{7}|-\d{1,7})$/.test(text);
    const possibleClippedTail = /^\d{5}$/.test(text);
    if (
      (possibleMiddleGroup || possibleClippedTail) &&
      inUpperHeaderArea &&
      headerColumns.some(({ idLaneX, scale }) => {
        const offset = (start.x - idLaneX) / scale;
        return possibleMiddleGroup
          ? offset >= 20 && offset <= 35
          : offset >= 45 && offset <= 65;
      })
    ) {
      return true;
    }
    if (
      /^(?:ord|orde)$/.test(text) &&
      headerColumns.some(
        ({ idLaneX, scale }) => Math.abs(start.x - idLaneX) <= 4 * scale,
      )
    ) {
      return true;
    }
    // A clipped or split trailing group can survive farther right than the marker.
    if (
      /^-?\d{1,7}$/.test(text) &&
      headerColumns.some(({ idLaneX, idEnd, scale }) => {
        const inCanonicalLane =
          start.x >= idLaneX + 35 * scale &&
          start.x <= idLaneX + (inUpperHeaderArea ? 76 : 65) * scale;
        const inMeasuredLane =
          inUpperHeaderArea &&
          idEnd !== undefined &&
          start.x >= idEnd - 38 * scale &&
          start.x <= idEnd + 6 * scale;
        if (!inCanonicalLane && !inMeasuredLane) return false;
        const inFullSuffixLane =
          inCanonicalLane && start.x <= idLaneX + 65 * scale;
        // Near the top of a sheet, also check the nominal end when run width is unavailable.
        const endsNearIdSuffix = (item: AmazonPdfTextItem, digits: string) => {
          if (!inUpperHeaderArea || !/^\d{1,7}$/.test(digits)) {
            return false;
          }
          const measuredWidth =
            item.width && item.width > 0 && Number.isFinite(item.width)
              ? item.width
              : undefined;
          const lastRunDigitCount = compactHeaderEvidence(item.text).length;
          // Without a measured width, estimate only to reject ambiguous evidence.
          const width = measuredWidth ?? lastRunDigitCount * 2.8 * scale;
          const end = item.x + width;
          const endOffset = (end - idLaneX) / scale;
          return (
            (endOffset >= 66 && endOffset <= 76) ||
            (idEnd !== undefined && Math.abs(end - idEnd) <= 6 * scale)
          );
        };
        if (
          (inFullSuffixLane && /^(?:\d{6,7}|-\d{1,7})$/.test(text)) ||
          endsNearIdSuffix(start, text)
        ) {
          return true;
        }
        let previous = start;
        let suffix = text;
        for (const next of adjacentLineRuns(
          start,
          items,
          scale,
          Math.max(idLaneX + 80 * scale, (idEnd ?? idLaneX) + 6 * scale),
        )) {
          const gap = textRunGap(previous, next, scale);
          const digits = compactHeaderEvidence(next.text);
          if (
            claimedIdRuns.has(next) ||
            gap === null ||
            gap > 2 * scale ||
            !/^\d{1,6}$/.test(digits)
          ) {
            break;
          }
          suffix += digits;
          if (
            (inFullSuffixLane && /^\d{6,7}$/.test(suffix)) ||
            endsNearIdSuffix(next, suffix)
          ) {
            return true;
          }
          if (suffix.length > 7) break;
          previous = next;
        }
        return false;
      })
    ) {
      return true;
    }
    if (!isHeaderEvidence(text) && !isPossibleFragment(text)) return false;
    return headerColumns.some(({ idLaneX, scale }) => {
      const offset = (start.x - idLaneX) / scale;
      if (offset < -4 || offset > 40) return false;
      const isBoundedEvidence = (fragment: string) =>
        isHeaderEvidence(fragment) ||
        (inUpperHeaderArea &&
          offset >= 20 &&
          offset <= 35 &&
          /^-\d{1,7}$/.test(fragment));
      if (isBoundedEvidence(text)) return true;
      let fragment = text;
      for (const next of adjacentLineRuns(
        start,
        items,
        scale,
        idLaneX + 40 * scale,
      )) {
        if (claimedIdRuns.has(next)) break;
        fragment += compactHeaderEvidence(next.text);
        if (isBoundedEvidence(fragment)) return true;
        if (!isPossibleFragment(fragment)) break;
      }
      return false;
    });
  });
}

function hasDamagedPlacedHeader(
  items: readonly AmazonPdfTextItem[],
  claimedLabelRuns: ReadonlySet<AmazonPdfTextItem>,
  headerColumns: readonly Header[],
) {
  return items.some(start => {
    if (claimedLabelRuns.has(start)) return false;
    let text = compactText(start.text);
    if (!orderPlacedLabel.startsWith(text)) return false;
    const column = headerColumns.find(
      ({ left, scale }) => Math.abs(start.x - left) <= 4 * scale,
    );
    if (!column) return false;
    if (text.startsWith('orderp')) return true;
    for (const next of adjacentLineRuns(
      start,
      items,
      column.scale,
      start.x + 48 * column.scale,
    )) {
      if (claimedLabelRuns.has(next)) break;
      text += compactText(next.text);
      if (!orderPlacedLabel.startsWith(text)) break;
      if (text.startsWith('orderp')) return true;
    }
    return false;
  });
}

function headerRunsAreAdjacent(
  previous: AmazonPdfTextItem,
  next: AmazonPdfTextItem,
  scale: number,
) {
  return previous.width
    ? textRunGap(previous, next, scale) !== null
    : next.x - previous.x <= 48 * scale;
}

function findHeaderTokens(
  items: readonly AmazonPdfTextItem[],
  label: string,
): HeaderToken[] {
  const canHaveId = label === orderIdLabel;
  const matches = (text: string) =>
    canHaveId ? text.startsWith(label) : text === label;

  return items.flatMap(start => {
    let text = compactText(start.text);
    if (matches(text)) return [{ start, text, runs: [start] }];
    if (!label.startsWith(text)) return [];

    const scale = start.height / 5.2;
    const runs = [start];
    let previous = start;
    for (const next of adjacentLineRuns(
      start,
      items,
      scale,
      start.x + 48 * scale,
    )) {
      if (!headerRunsAreAdjacent(previous, next, scale)) break;
      text += compactText(next.text);
      if (!matches(text) && !label.startsWith(text)) break;
      runs.push(next);
      if (matches(text)) {
        if (
          items.some(
            item =>
              !runs.includes(item) &&
              item.x >= start.x &&
              item.x <= next.x &&
              Math.abs(item.y - start.y) <= 2 * scale,
          )
        ) {
          throw ambiguousHeader();
        }
        return [{ start, text, runs }];
      }
      previous = next;
    }
    return [];
  });
}

function readHeaderOrderId(
  marker: HeaderToken,
  items: readonly AmazonPdfTextItem[],
  scale: number,
  left = marker.start.x,
) {
  let id = marker.text.replace(/^(?:order|rder|der|er|r)?#/, '');
  const needsMeasuredMarkerGap = partialOrderIdLabel.test(marker.text) && !id;
  const runs = [...marker.runs];
  const { start } = marker;
  const right = start.x + 100 * scale;
  let previous = marker.runs.at(-1) ?? start;
  if (!orderIdPattern.test(id)) {
    for (const next of adjacentLineRuns(previous, items, scale, right)) {
      if (
        (!id && next.x - start.x > 40 * scale) ||
        (needsMeasuredMarkerGap &&
          previous === start &&
          textRunGap(previous, next, scale) === null) ||
        !headerRunsAreAdjacent(previous, next, scale)
      ) {
        break;
      }
      id += compactText(next.text);
      runs.push(next);
      if (orderIdPattern.test(id)) break;
      if (!orderIdPrefixPattern.test(id)) return null;
      previous = next;
    }
  }
  if (
    !orderIdPattern.test(id) ||
    items.some(
      item =>
        !runs.includes(item) &&
        item.x >= left &&
        item.x < right &&
        Math.abs(item.y - start.y) <= 2 * scale &&
        (/^(?:order|#?[\d-]*)$/.test(compactHeaderEvidence(item.text)) ||
          partialOrderIdLabel.test(compactText(item.text))),
    )
  ) {
    return null;
  }
  return { id, runs };
}

function findHeaders(
  items: readonly NormalizedTextItem[],
  previousHeader?: Header,
) {
  const labels = findHeaderTokens(items, orderPlacedLabel);
  const totals = findHeaderTokens(items, 'total');
  const marked = findHeaderTokens(items, orderIdLabel).map(marker => ({
    marker,
    scale: marker.start.height / 5.2,
    bare: false,
    orderId: undefined,
  }));
  const bare = labels.flatMap(({ start: label }) => {
    const scale = label.height / 5.2;
    if (
      marked.some(
        ({ marker }) => Math.abs(marker.start.y - label.y) <= 2 * scale,
      )
    ) {
      return [];
    }
    const left = label.x + 270 * scale;
    return items.flatMap(start => {
      const text = compactText(start.text);
      const id = text.replace(/^#/, '');
      if (
        Math.abs(start.y - label.y) > 2 * scale ||
        start.x < left ||
        start.x > label.x + 345 * scale ||
        !(
          text === '#' ||
          partialOrderIdLabel.test(text) ||
          orderIdPattern.test(id) ||
          orderIdPrefixPattern.test(id)
        )
      ) {
        return [];
      }
      const marker = { start, text, runs: [start] };
      const orderId = readHeaderOrderId(marker, items, scale, left);
      return orderId ? [{ marker, scale, bare: true, orderId }] : [];
    });
  });
  const markers = [...marked, ...bare].sort(
    (first, second) => second.marker.start.y - first.marker.start.y,
  );
  const matchedLabels = new Set<HeaderToken>();
  const claimedIdRuns = new Set<AmazonPdfTextItem>();
  const claimedLabelRuns = new Set<AmazonPdfTextItem>();
  const matchedTotalLabels = new Set<HeaderToken>();
  const headers: Header[] = [];

  for (const [
    index,
    { marker, scale, bare, orderId: bareId },
  ] of markers.entries()) {
    const { x: right, y } = marker.start;
    const nextMarker = markers[index + 1]?.marker.start;
    const lowerBound = nextMarker ? nextMarker.y + 2 * scale : -Infinity;
    const sameRow = (item: AmazonPdfTextItem) =>
      Math.abs(item.y - y) <= 2 * scale;
    const placed = labels.filter(
      label => sameRow(label.start) && label.start.x < right,
    );
    if (placed.length !== 1 || matchedLabels.has(placed[0])) {
      throw ambiguousHeader();
    }
    const label = placed[0];
    const orderId =
      bareId ??
      readHeaderOrderId(
        marker,
        items,
        scale,
        Math.min(right, label.start.x + 270 * scale),
      );
    if (!orderId || orderId.runs.some(run => claimedIdRuns.has(run))) {
      throw ambiguousHeader();
    }
    matchedLabels.add(label);
    for (const run of label.runs) claimedLabelRuns.add(run);
    for (const run of orderId.runs) claimedIdRuns.add(run);
    const totalLabels = totals.filter(
      ({ start }) =>
        sameRow(start) && start.x > label.start.x && start.x < right,
    );
    const totalLabel = totalLabels.length === 1 ? totalLabels[0] : undefined;
    if (totalLabel) matchedTotalLabels.add(totalLabel);
    const date =
      readHeaderValue(
        items,
        label.start,
        scale,
        lowerBound,
        Math.min(totalLabels[0]?.start.x ?? right, label.start.x + 66 * scale),
        parseOrderDate,
      )?.value ?? null;
    const total = totalLabel
      ? findOrderTotal(items, totalLabel.start, scale, lowerBound, right)
      : null;
    if (bare && (!date || !total)) throw ambiguousHeader();
    const labelPitch = totalLabel ? totalLabel.start.x - label.start.x : 0;
    const lastIdRun = orderId.runs.at(-1);
    headers.push({
      orderId: orderId.id,
      y,
      left: label.start.x,
      right,
      // Bare IDs start after the missing marker; the placed/total columns retain the print layout.
      idLaneX:
        bare && labelPitch >= 60 * scale && labelPitch <= 75 * scale
          ? label.start.x + labelPitch * (303 / 66)
          : right,
      idEnd:
        lastIdRun?.width &&
        lastIdRun.width > 0 &&
        Number.isFinite(lastIdRun.width)
          ? lastIdRun.x + lastIdRun.width
          : undefined,
      scale,
      totalLabelX: totalLabel?.start.x,
      date,
      total,
    });
  }
  const hasUnclaimedSplitLabel = items.some(
    item =>
      !claimedIdRuns.has(item) &&
      !claimedLabelRuns.has(item) &&
      /^order$/i.test(item.text) &&
      items.some(
        next =>
          next.x > item.x &&
          next.x - item.x <= 8 * item.height &&
          Math.abs(item.y - next.y) <= item.height / 2 &&
          /^(?:placed$|#)/i.test(next.text),
      ),
  );
  const headerColumns = previousHeader ? [previousHeader, ...headers] : headers;
  const hasUnclaimedHeaderTotal = totals.some(total => {
    const { x, y } = total.start;
    if (matchedTotalLabels.has(total) || y < 0 || y > US_PRINT_PAGE_TOP_Y) {
      return false;
    }
    const columns = headerColumns.filter(
      ({ totalLabelX, scale }) =>
        totalLabelX !== undefined && Math.abs(x - totalLabelX) <= 2 * scale,
    );
    if (!columns.length) return false;
    if (y >= PAGE_SEAM_TOP_Y) return true;
    // A lower Total could be a product title if a local purchase control supports it.
    return !columns.some(({ right, scale }) =>
      items.some(item => {
        const gap = y - item.y;
        return (
          gap >= 10 * scale &&
          gap <= 40 * scale &&
          Math.abs(item.x - x - 18 * scale) <= 4 * scale &&
          looksLikePurchaseControl(item) &&
          readExactLineLabel(item, items, scale, right, [
            compactPurchaseControl,
          ]) !== null
        );
      }),
    );
  });
  if (
    matchedLabels.size !== labels.length ||
    items.some(
      item => orderIdEvidence.test(item.text) && !claimedIdRuns.has(item),
    ) ||
    hasUnclaimedSplitOrderId(items, claimedIdRuns) ||
    hasDamagedRightHeader(items, claimedIdRuns, headerColumns) ||
    hasDamagedPlacedHeader(items, claimedLabelRuns, headerColumns) ||
    hasUnclaimedHeaderTotal ||
    hasUnclaimedSplitLabel ||
    hasUnclaimedHeaderValues(items, headers)
  ) {
    throw ambiguousHeader();
  }
  return headers.sort((first, second) => second.y - first.y);
}

function compactText(text: string) {
  return text.toLowerCase().replace(/\s+/g, '');
}

function compactHeaderEvidence(text: string) {
  // Treat lookalike separators as header evidence without repairing any order ID.
  return compactText(text).replace(/[\u2010-\u2015\u2212\uFF0D]/gu, '-');
}

function looksLikePurchaseControl(item: AmazonPdfTextItem) {
  const value = compactText(item.text);
  return value.length > 0 && compactPurchaseControl.startsWith(value);
}

function adjacentLineRuns<TextItem extends AmazonPdfTextItem>(
  start: AmazonPdfTextItem,
  items: readonly TextItem[],
  scale: number,
  right: number,
) {
  return items
    .filter(
      item =>
        item.x > start.x &&
        item.x < right &&
        Math.abs(item.y - start.y) <= 2 * scale,
    )
    .sort((first, second) => first.x - second.x);
}

function textRunGap(
  previous: AmazonPdfTextItem,
  next: AmazonPdfTextItem,
  scale: number,
) {
  if (!previous.width) return null;
  const gap = next.x - previous.x - previous.width;
  return gap >= -2 * scale && gap <= 8 * scale ? gap : null;
}

function readExactLineLabel(
  start: AmazonPdfTextItem,
  items: readonly AmazonPdfTextItem[],
  scale: number,
  right: number,
  labels: readonly string[],
) {
  let text = compactText(start.text);
  let previous = start;
  const runs = [start];
  if (labels.includes(text)) return runs;
  for (const next of adjacentLineRuns(start, items, scale, right)) {
    if (textRunGap(previous, next, scale) === null) break;
    text += compactText(next.text);
    if (!labels.some(label => label.startsWith(text))) break;
    previous = next;
    runs.push(next);
    if (labels.includes(text)) return runs;
  }
  return null;
}

function readTitleLine(
  start: NormalizedTextItem,
  items: readonly NormalizedTextItem[],
  scale: number,
  right: number,
) {
  let text = start.text;
  let previous = start;
  const runs = [start];
  for (const next of adjacentLineRuns(start, items, scale, right)) {
    const gap = textRunGap(previous, next, scale);
    // The 51-unit lane separation can shrink by 4 units at either title start.
    // Do not absorb text near the next lane even when its control is missing.
    if (
      gap === null ||
      gap > Math.min(previous.height, next.height) / 2 ||
      next.x - start.x >= 43 * scale
    ) {
      return null;
    }
    const wordBoundary =
      previous.endsWithSpace || next.startsWithSpace || gap > 0.5 * scale;
    text += `${wordBoundary ? ' ' : ''}${next.text}`;
    previous = next;
    runs.push(next);
  }
  return { text, runs };
}

function readPageEndProductText(
  unclaimedItems: readonly NormalizedTextItem[],
  claimedItems: readonly AmazonPdfTextItem[],
  scale: number,
  right: number,
): PageEndProductFragment | null {
  const first = unclaimedItems[0];
  if (
    first.y > PAGE_SEAM_BOTTOM_Y ||
    unclaimedItems.some(item => item.y < 0) ||
    claimedItems.some(item => item.y <= first.y + 5 * scale)
  ) {
    return null;
  }
  if (unclaimedItems.every(item => first.y - item.y <= 2 * scale)) {
    const row = [...unclaimedItems].sort((a, b) => a.x - b.x);
    if (row[row.length - 1].x - row[0].x >= 43 * scale) return { row };
  }
  const text: string[] = [];
  const consumed = new Set<AmazonPdfTextItem>();
  let previousLine: AmazonPdfTextItem | undefined;
  for (const start of unclaimedItems) {
    if (consumed.has(start)) continue;
    if (Math.abs(start.x - first.x) > 4 * scale) return null;
    if (previousLine) {
      const gap = previousLine.y - start.y;
      if (gap < 5 * scale || gap > 12 * scale) return null;
    }
    const line = readTitleLine(start, unclaimedItems, scale, right);
    if (!line || line.runs.some(item => consumed.has(item))) return null;
    for (const item of line.runs) consumed.add(item);
    text.push(line.text);
    previousLine = start;
  }
  return { x: first.x, text: text.join(' ') };
}

function alignPageEndProductText(
  fragment: PageEndProductFragment,
  openingRow: readonly { start: AmazonPdfTextItem; index: number }[],
  products: readonly string[],
  scale: number,
  right: number,
): CollectedPageBreakText | null {
  const align = (x: number) =>
    openingRow.filter(
      ({ start }) =>
        start.y >= PAGE_SEAM_TOP_Y &&
        start.y <= US_PRINT_PAGE_TOP_Y &&
        Math.abs(start.x - x) <= 4 * scale,
    );
  if ('x' in fragment) {
    const [aligned, competing] = align(fragment.x);
    return aligned && !competing
      ? {
          productIndex: aligned.index,
          coveredProductCount: 1,
          before: fragment.text,
          after: products[aligned.index],
        }
      : null;
  }

  // Only a contiguous block of opening titles fits in a single unsegmented section.
  const indices: number[] = [];
  const before: string[] = [];
  const consumed = new Set<AmazonPdfTextItem>();
  for (const start of fragment.row) {
    if (consumed.has(start)) continue;
    const [aligned, competing] = align(start.x);
    const previous = indices.at(-1);
    if (
      !aligned ||
      competing ||
      (previous !== undefined && aligned.index !== previous + 1)
    ) {
      return null;
    }
    const next = openingRow.find(
      product => product.index === aligned.index + 1,
    );
    const laneRight = next ? next.start.x - 4 * scale : right;
    const line = readTitleLine(start, fragment.row, scale, laneRight);
    if (!line || line.runs.some(run => consumed.has(run))) return null;
    for (const run of line.runs) consumed.add(run);
    indices.push(aligned.index);
    before.push(line.text);
  }
  if (indices.length < 2) return null;
  return {
    productIndex: indices[0],
    coveredProductCount: indices.length,
    before: before.join('\n'),
    after: indices.map(index => products[index]).join('\n'),
  };
}

function collectProducts(
  items: readonly NormalizedTextItem[],
  order: OpenOrder,
  pageNumber: number,
  reachesPageEnd: boolean,
) {
  const { left, right, scale } = order.header;
  const beforeProductIndex = order.products.length;
  const insideOrder = (item: AmazonPdfTextItem) =>
    item.x >= left && item.x < right;
  for (const item of items) {
    if (Math.abs(item.x - left) > 4 * scale) continue;
    const value = compactText(item.text);
    if (!cancelledLabels.some(label => label.startsWith(value))) continue;
    if (readExactLineLabel(item, items, scale, right, cancelledLabels)) {
      order.cancelled = true;
    } else {
      order.unresolvedProduct = true;
    }
  }
  const controls: AmazonPdfTextItem[] = [];
  const purchaseControlRuns = new Set<AmazonPdfTextItem>();
  for (const item of items) {
    if (
      !insideOrder(item) ||
      !looksLikePurchaseControl(item) ||
      purchaseControlRuns.has(item)
    ) {
      continue;
    }
    const runs = readExactLineLabel(item, items, scale, right, [
      compactPurchaseControl,
    ]);
    if (!runs) {
      order.unresolvedProduct = true;
      continue;
    }
    controls.push(item);
    for (const run of runs) purchaseControlRuns.add(run);
  }
  const rows: AmazonPdfTextItem[][] = [];
  for (const control of controls) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y - control.y) <= 2 * scale) row.push(control);
    else rows.push([control]);
  }
  const usedTitleItems = new Set<AmazonPdfTextItem>();
  const firstRowProducts: { start: AmazonPdfTextItem; index: number }[] = [];
  for (const row of rows) {
    row.sort((first, second) => first.x - second.x);
    for (const [index, control] of row.entries()) {
      // Product positions are relative to their controls on the verified US print layout.
      const titleX = control.x - 18 * scale;
      let previousControlY = Infinity;
      for (let i = controls.length - 1; i >= 0; i--) {
        const previous = controls[i];
        if (
          previous.y - control.y > 2 * scale &&
          Math.abs(previous.x - control.x) <= 4 * scale
        ) {
          previousControlY = previous.y;
          break;
        }
      }
      const candidates = items.filter(
        item =>
          item.y > control.y &&
          item.y < previousControlY &&
          insideOrder(item) &&
          Math.abs(item.x - titleX) <= 4 * scale &&
          !purchaseControlRuns.has(item),
      );
      const last = candidates.at(-1);
      const gap = last ? last.y - control.y : Infinity;
      if (!last || gap < 10 * scale || gap > 40 * scale) {
        order.unresolvedProduct = true;
        continue;
      }
      const title = [last];
      for (let i = candidates.length - 2; i >= 0; i--) {
        const line = candidates[i];
        const lineGap = line.y - title[0].y;
        if (lineGap < 5 * scale) {
          order.unresolvedProduct = true;
          break;
        }
        if (lineGap > 12 * scale) break;
        title.unshift(line);
      }
      const nextControl = row[index + 1];
      const titleRight = nextControl ? nextControl.x - 22 * scale : right;
      const titleLines = title.map(item =>
        readTitleLine(item, items, scale, titleRight),
      );
      const resolvedTitleLines = titleLines.filter(line => line !== null);
      if (
        resolvedTitleLines.length !== title.length ||
        resolvedTitleLines.some(line =>
          line.runs.some(item => usedTitleItems.has(item)),
        )
      ) {
        order.unresolvedProduct = true;
        continue;
      }
      for (const line of resolvedTitleLines) {
        for (const item of line.runs) usedTitleItems.add(item);
      }
      if (row === rows[0]) {
        firstRowProducts.push({
          start: title[0],
          index: order.products.length,
        });
      }
      order.products.push(resolvedTitleLines.map(line => line.text).join(' '));
    }
  }
  if (order.cancelled) return;

  const pageEndProductText = order.pageEndProductText;
  order.pageEndProductText = undefined;
  if (pageEndProductText) {
    // Alignment can place both fragments under the order, but cannot establish item count.
    const alignedText =
      !order.unresolvedProduct &&
      pageEndProductText.pageNumber + 1 === pageNumber &&
      firstRowProducts.length === rows[0]?.length &&
      alignPageEndProductText(
        pageEndProductText,
        firstRowProducts,
        order.products,
        scale,
        right,
      );
    if (alignedText) {
      order.unsegmentedProductText.push({
        ...alignedText,
        ...(beforeProductIndex === alignedText.productIndex
          ? {}
          : { beforeProductIndex }),
      });
    } else {
      order.unresolvedProduct = true;
    }
  }
  const unclaimedItems = items.filter(
    item =>
      insideOrder(item) &&
      !purchaseControlRuns.has(item) &&
      !usedTitleItems.has(item),
  );
  if (!unclaimedItems.length) return;
  const pageEndFragment =
    reachesPageEnd &&
    !order.unresolvedProduct &&
    readPageEndProductText(
      unclaimedItems,
      [...purchaseControlRuns, ...usedTitleItems],
      scale,
      right,
    );
  if (pageEndFragment) {
    order.pageEndProductText = { ...pageEndFragment, pageNumber };
  } else {
    order.unresolvedProduct = true;
  }
}

function finishOrder(order: OpenOrder): AmazonPdfOrderObservation {
  const { orderId, date, total } = order.header;
  const observation = { orderId, date, total, products: order.products };
  if (order.cancelled) return { ...observation, status: 'cancelled' };
  if (
    !date ||
    !total ||
    !/[1-9]/.test(total) ||
    order.unresolvedProduct ||
    order.pageEndProductText ||
    !order.products.length
  ) {
    return { ...observation, status: 'invalid' };
  }
  const unsegmentedProductText = order.unsegmentedProductText;
  if (unsegmentedProductText.length) {
    const unsegmentedIndices = new Set<number>();
    const sections: UnsegmentedAmazonPdfProductText[] = [];
    for (const pair of unsegmentedProductText) {
      const previouslyRemoved = unsegmentedIndices.size;
      sections.push({
        before: pair.before,
        after: pair.after,
        productIndex: pair.productIndex - previouslyRemoved,
        ...(pair.beforeProductIndex === undefined
          ? {}
          : {
              beforeProductIndex: pair.beforeProductIndex - previouslyRemoved,
            }),
      });
      for (let offset = 0; offset < pair.coveredProductCount; offset++) {
        unsegmentedIndices.add(pair.productIndex + offset);
      }
    }
    return {
      ...observation,
      status: 'valid',
      products: order.products.filter(
        (_product, index) => !unsegmentedIndices.has(index),
      ),
      unsegmentedProductText: sections,
    };
  }
  return { ...observation, status: 'valid' };
}

export function parseAmazonPdfPages(
  pages: readonly (readonly AmazonPdfTextItem[])[],
): AmazonPdfOrderObservation[] {
  const orders: AmazonPdfOrderObservation[] = [];
  let openOrder: OpenOrder | undefined;

  for (const [pageIndex, page] of pages.entries()) {
    const pageNumber = pageIndex + 1;
    if (page.length > MAX_AMAZON_PDF_ITEMS_PER_SHEET) {
      throw new AmazonPdfLayoutError(
        'A sheet contains too many Amazon order text items.',
      );
    }
    const items = page
      .filter(item => item.text.trim())
      .map(item => ({
        ...item,
        text: item.text.trim().replace(/\s+/g, ' '),
        startsWithSpace: /^\s/.test(item.text),
        endsWithSpace: /\s$/.test(item.text),
      }))
      .sort((first, second) => second.y - first.y || first.x - second.x);
    if (
      !items.length ||
      items.some(
        item =>
          !Number.isFinite(item.x) ||
          !Number.isFinite(item.y) ||
          !Number.isFinite(item.height) ||
          item.height <= 0,
      )
    ) {
      throw new AmazonPdfLayoutError(
        'A sheet has no readable Amazon order text.',
      );
    }
    const headers = findHeaders(items, openOrder?.header);
    const firstHeader = headers[0];
    if (!openOrder && !firstHeader) {
      throw new AmazonPdfLayoutError(
        'The first sheet has no supported Amazon order header.',
      );
    }
    const continuation = firstHeader
      ? items.filter(item => item.y > firstHeader.y + 2 * firstHeader.scale)
      : items;
    if (openOrder) {
      const priorProductCount = openOrder.products.length;
      collectProducts(continuation, openOrder, pageNumber, !firstHeader);
      if (!firstHeader && priorProductCount === openOrder.products.length) {
        throw new AmazonPdfLayoutError(
          'A sheet has neither an Amazon order header nor identifiable continuation products.',
        );
      }
    } else if (
      firstHeader &&
      continuation.some(
        item =>
          item.x >= firstHeader.left &&
          item.x < firstHeader.right &&
          looksLikePurchaseControl(item),
      )
    ) {
      throw new AmazonPdfLayoutError(
        'A product appears before the first Amazon order header.',
      );
    }

    for (const [index, header] of headers.entries()) {
      if (openOrder) orders.push(finishOrder(openOrder));
      openOrder = {
        header,
        cancelled: false,
        unresolvedProduct: false,
        products: [],
        unsegmentedProductText: [],
      };
      const nextHeader = headers[index + 1];
      const lowerBound = nextHeader
        ? nextHeader.y + 2 * nextHeader.scale
        : -Infinity;
      collectProducts(
        items.filter(
          item => item.y < header.y - 14 * header.scale && item.y > lowerBound,
        ),
        openOrder,
        pageNumber,
        !nextHeader,
      );
    }
  }
  if (!openOrder) {
    throw new AmazonPdfLayoutError(
      'No supported Amazon order headers were found.',
    );
  }
  orders.push(finishOrder(openOrder));
  return orders;
}
