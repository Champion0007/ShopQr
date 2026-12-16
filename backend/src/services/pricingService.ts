import { env } from "../config/env.js";

export type OrderPrintOptions = {
  colour: boolean;
  paperSize: "A4" | "A3";
  doubleSided: boolean;
  copies: number;
};

export type OrderPricingDocument = {
  pageCount?: number | null;
};

export type OrderPriceCalculation = {
  totalPages: number;
  copies: number;
  estimatedPrice: number;
};

export function calculateOrderPrice({
  documents,
  printOptions,
  shopPricing,
}: {
  documents: OrderPricingDocument[];
  printOptions: OrderPrintOptions;
  shopPricing: { blackWhitePerPage: number; colourPerPage: number };
}): OrderPriceCalculation {
  const copies = Number(printOptions.copies);
  if (!Number.isInteger(copies) || !Number.isFinite(copies) || copies < 1 || copies > env.MAX_COPIES_PER_ORDER) {
    throw new Error(`Copies must be a whole number between 1 and ${env.MAX_COPIES_PER_ORDER}`);
  }

  const totalPages = documents.reduce((sum, document) => {
    const pageCount = Number(document.pageCount ?? 1);
    if (!Number.isFinite(pageCount) || pageCount < 1) {
      return sum + 1;
    }
    return sum + pageCount;
  }, 0);

  const perPage = printOptions.colour
    ? shopPricing.colourPerPage
    : shopPricing.blackWhitePerPage;

  const estimatedPrice = totalPages * perPage * copies;

  return {
    totalPages,
    copies,
    estimatedPrice,
  };
}
