import type { AmazonPdfOrderObservation } from './amazon-pdf-geometry';

export function amazonReviewProductText(
  option: Extract<AmazonPdfOrderObservation, { status: 'valid' }>,
) {
  return Array.from({ length: option.products.length + 1 }, (_, index) => [
    ...(option.unsegmentedProductText ?? []).flatMap(section => [
      ...((section.beforeProductIndex ?? section.productIndex) === index
        ? [section.before]
        : []),
      ...(section.productIndex === index ? [section.after] : []),
    ]),
    ...(index < option.products.length ? [option.products[index]] : []),
  ]).flat();
}
