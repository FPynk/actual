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
  // Insertion index among complete products; neither fragment counts as an item.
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
      unsegmentedProductText?: UnsegmentedAmazonPdfProductText;
    }
  | { status: 'invalid' | 'cancelled'; unsegmentedProductText?: never }
);

export class AmazonPdfLayoutError extends Error {}

const MAX_AMAZON_PDF_ITEMS_PER_SHEET = 4_000;
const PAGE_SEAM_BOTTOM_Y = 60;
const PAGE_SEAM_TOP_Y = 700;
const US_PRINT_PAGE_TOP_Y = 792;
const orderIdPattern = /^\d{3}-\d{7}-\d{7}$/;
const orderIdEvidence = /\b\d{3}-\d{7}-\d{7}\b/;
const orderIdPrefixPattern = /^\d{1,3}(?:-\d{0,7}(?:-\d{0,6})?)?$/;
const rightHeaderIdPrefix = /^\d{3}-(?:\d{4,7}|\d{7}-\d{0,6})$/;
const orderIdLabel = /^order\s*#\s*/i;
const placedLabel = /^order placed$/i;
const totalLabel = /^total$/i;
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
  scale: number;
  date: string | null;
  total: string | null;
};

type OpenOrder = {
  header: Header;
  cancelled: boolean;
  unresolvedProduct: boolean;
  products: string[];
  pageEndProductText?: { pageNumber: number; text: string; x: number };
  unsegmentedProductText?: UnsegmentedAmazonPdfProductText;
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

function findValueBelowLabel(
  items: readonly AmazonPdfTextItem[],
  label: AmazonPdfTextItem,
  scale: number,
  lowerBound: number,
) {
  const values = items.filter(item => {
    const gap = label.y - item.y;
    return (
      item.y > lowerBound &&
      gap >= 4 * scale &&
      gap <= 14 * scale &&
      Math.abs(item.x - label.x) <= 4 * scale
    );
  });
  if (values.length !== 1) return null;
  return values[0];
}

function findOrderTotal(
  items: readonly AmazonPdfTextItem[],
  label: AmazonPdfTextItem,
  scale: number,
  lowerBound: number,
  right: number,
) {
  const value = findValueBelowLabel(items, label, scale, lowerBound);
  if (!value) return null;
  const total = parseOrderTotal(value.text);
  if (!total) return null;
  const hasAmbiguousTotal = items.some(item => {
    if (
      item === value ||
      item.y <= lowerBound ||
      item.x >= right ||
      Math.abs(item.y - value.y) > 2 * scale
    ) {
      return false;
    }
    if (/^(?:[+\-−–—(]?\s*[$€£¥]\s*\d|\d+[.,]\d{2}$)/u.test(item.text)) {
      return true;
    }
    if (!/^(?:[-−–—+()]|[\d.,]+)$/u.test(item.text)) return false;
    const gap =
      item.x < value.x
        ? value.x - item.x - (item.width ?? 0)
        : item.x - value.x - (value.width ?? 30 * scale);
    return Math.abs(gap) <= 8 * scale;
  });
  return hasAmbiguousTotal ? null : total;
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
  const isHeaderEvidence = (text: string) =>
    text.startsWith(marker) || rightHeaderIdPrefix.test(text.replace(/^#/, ''));
  const isPossibleFragment = (text: string) =>
    marker.startsWith(text) ||
    text === '#' ||
    orderIdPrefixPattern.test(text.replace(/^#/, ''));

  return items.some(start => {
    if (claimedIdRuns.has(start)) return false;
    let text = compactText(start.text);
    if (!isHeaderEvidence(text) && !isPossibleFragment(text)) return false;
    const column = headerColumns.find(
      ({ right, scale }) =>
        start.x >= right - 4 * scale && start.x <= right + 40 * scale,
    );
    if (!column) return false;
    if (isHeaderEvidence(text)) return true;

    for (const next of adjacentLineRuns(
      start,
      items,
      column.scale,
      column.right + 40 * column.scale,
    )) {
      if (claimedIdRuns.has(next)) break;
      text += compactText(next.text);
      if (isHeaderEvidence(text)) return true;
      if (!isPossibleFragment(text)) break;
    }
    return false;
  });
}

function findHeaders(
  items: readonly AmazonPdfTextItem[],
  previousHeader?: Header,
) {
  const markers = items.filter(item => orderIdLabel.test(item.text));
  const labels = items.filter(item => placedLabel.test(item.text));
  const standaloneIds = items.filter(item => orderIdPattern.test(item.text));
  const matchedLabels = new Set<AmazonPdfTextItem>();
  const claimedIdRuns = new Set<AmazonPdfTextItem>();
  const headers: Header[] = [];

  for (const [index, marker] of markers.entries()) {
    const scale = marker.height / 5.2;
    const nextMarker = markers[index + 1];
    const lowerBound = nextMarker ? nextMarker.y + 2 * scale : -Infinity;
    const sameRow = (item: AmazonPdfTextItem) =>
      Math.abs(item.y - marker.y) <= 2 * scale;
    const placed = labels.filter(label => sameRow(label) && label.x < marker.x);
    let id = marker.text.replace(orderIdLabel, '');
    if (!id) {
      const adjacentIds = standaloneIds.filter(
        item =>
          sameRow(item) && item.x > marker.x && item.x - marker.x <= 40 * scale,
      );
      if (adjacentIds.length === 1 && !claimedIdRuns.has(adjacentIds[0])) {
        id = adjacentIds[0].text;
        claimedIdRuns.add(adjacentIds[0]);
      }
    }
    if (
      !orderIdPattern.test(id) ||
      placed.length !== 1 ||
      matchedLabels.has(placed[0])
    ) {
      throw new AmazonPdfLayoutError(
        'An Amazon order header cannot be identified.',
      );
    }
    const label = placed[0];
    matchedLabels.add(label);
    claimedIdRuns.add(marker);
    const totals = items.filter(
      item =>
        sameRow(item) &&
        item.x > label.x &&
        item.x < marker.x &&
        totalLabel.test(item.text),
    );
    headers.push({
      orderId: id,
      y: marker.y,
      left: label.x,
      right: marker.x,
      scale,
      date: parseOrderDate(
        findValueBelowLabel(items, label, scale, lowerBound)?.text ?? '',
      ),
      total:
        totals.length === 1
          ? findOrderTotal(items, totals[0], scale, lowerBound, marker.x)
          : null,
    });
  }
  const hasSplitLabel = items.some(
    item =>
      /^order$/i.test(item.text) &&
      items.some(
        next =>
          next.x > item.x &&
          next.x - item.x <= 8 * item.height &&
          Math.abs(item.y - next.y) <= item.height / 2 &&
          /^(?:placed$|#)/i.test(next.text),
      ),
  );
  if (
    matchedLabels.size !== labels.length ||
    items.some(
      item => orderIdEvidence.test(item.text) && !claimedIdRuns.has(item),
    ) ||
    hasUnclaimedSplitOrderId(items, claimedIdRuns) ||
    hasDamagedRightHeader(
      items,
      claimedIdRuns,
      previousHeader ? [previousHeader, ...headers] : headers,
    ) ||
    hasSplitLabel ||
    hasUnclaimedHeaderValues(items, headers)
  ) {
    throw new AmazonPdfLayoutError(
      'An Amazon order header cannot be identified.',
    );
  }
  return headers.sort((first, second) => second.y - first.y);
}

function compactText(text: string) {
  return text.toLowerCase().replace(/\s+/g, '');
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
) {
  const first = unclaimedItems[0];
  if (
    first.y > PAGE_SEAM_BOTTOM_Y ||
    unclaimedItems.some(item => item.y < 0) ||
    claimedItems.some(item => item.y <= first.y + 5 * scale)
  ) {
    return null;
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

function collectProducts(
  items: readonly NormalizedTextItem[],
  order: OpenOrder,
  pageNumber: number,
  reachesPageEnd: boolean,
) {
  const { left, right, scale } = order.header;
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
  let firstProduct: { start: AmazonPdfTextItem; index: number } | undefined;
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
      if (row === rows[0] && row.length === 1) {
        firstProduct = { start: title[0], index: order.products.length };
      }
      order.products.push(resolvedTitleLines.map(line => line.text).join(' '));
    }
  }
  if (order.cancelled) return;

  const pageEndProductText = order.pageEndProductText;
  order.pageEndProductText = undefined;
  if (pageEndProductText) {
    // Alignment can place both fragments under the order, but cannot establish item count.
    if (
      !order.unresolvedProduct &&
      !order.unsegmentedProductText &&
      pageEndProductText.pageNumber + 1 === pageNumber &&
      firstProduct &&
      firstProduct.start.y >= PAGE_SEAM_TOP_Y &&
      firstProduct.start.y <= US_PRINT_PAGE_TOP_Y &&
      Math.abs(firstProduct.start.x - pageEndProductText.x) <= 4 * scale
    ) {
      order.unsegmentedProductText = {
        productIndex: firstProduct.index,
        before: pageEndProductText.text,
        after: order.products[firstProduct.index],
      };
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
    !order.unsegmentedProductText &&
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
  if (unsegmentedProductText) {
    return {
      ...observation,
      status: 'valid',
      products: order.products.filter(
        (_product, index) => index !== unsegmentedProductText.productIndex,
      ),
      unsegmentedProductText,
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
