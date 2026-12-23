import { Request, Response } from "@elements/app";
import {
  authorize,
  canFindVariants,
  describeVariants,
  findVariants,
  storeInventoryOptions,
} from "../../configure";
import { StockFilter, StockLevel, StoreInventoryAction } from "../../models";
import { stockPage } from "../../services";

/** How many variants one page of the list holds. */
const PAGE_SIZE = 25;

/** The longest search the page passes to the app's findVariants hook. */
const QUERY_LENGTH = 100;

/** The stock of one variant with what the app's describeVariants hook says about it. */
export interface InventoryRow extends StockLevel {
  title: string;
  sku: string;
  photoUrl: string | null;
}

/** What the page is narrowed to: the words typed in the search, and low stock only. */
export interface InventoryFilter {
  query: string;
  lowOnly: boolean;
}

/**
 * What the inventory page shows. title is the page's title, for the app's
 * <title>. path is where the app routes the page. rows is one page of the
 * variants that have a movement and that the filter keeps, the ones with
 * the fewest units available first. total is the count of those variants
 * on every page together. page is the page that was read, counted from 1,
 * and pageSize is the most rows on a page. filter is the `q` and `low` of
 * the query string. canSearch is whether the app passed a findVariants
 * hook: without it the page has no search field. canAdjust is whether the
 * current session may change stock: without it the page only lists.
 */
export interface InventoryData {
  title: string;
  path: string;
  rows: InventoryRow[];
  total: number;
  page: number;
  pageSize: number;
  filter: InventoryFilter;
  canSearch: boolean;
  canAdjust: boolean;
}

/* Whether the app's authorize hook returns true for changing stock. Only
   true is yes. The function that changes it asks again itself. */
function mayAdjust(): boolean {
  try {
    authorize(StoreInventoryAction.Adjust);
  } catch {
    return false;
  }

  return true;
}

/* The filter the query string asks for. A search is only read when the app
   can search its variants. */
function filterOf(req: Request, canSearch: boolean): InventoryFilter {
  const typed = String(req.query.q ?? "").trim().slice(0, QUERY_LENGTH);

  return {
    query: canSearch ? typed : "",
    lowOnly: req.query.low === "1",
  };
}

/* The stock filter for the page's filter. The app's hook turns the search
   words into the ids of the variants they match. */
function stockFilterOf(filter: InventoryFilter): StockFilter {
  if (filter.query === "") {
    return { lowOnly: filter.lowOnly };
  }

  return { variantIds: findVariants(filter.query), lowOnly: filter.lowOnly };
}

/**
 * Loads the inventory page. It reads `q`, the search words, `low`, which
 * is "1" for low stock only, and `page` from the query string, and reads
 * one page of variants. It has a route's signature, so an app's route
 * passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InventoryData {
  authorize(StoreInventoryAction.Read);

  const canSearch = canFindVariants();
  const filter = filterOf(req, canSearch);
  const stock = stockPage(stockFilterOf(filter), Number(req.query.page) || 1, PAGE_SIZE);
  const described = describeVariants(stock.levels.map((level) => level.variantId));

  const rows = stock.levels.map((level, at) => ({
    ...level,
    title: described[at].title,
    sku: described[at].sku,
    photoUrl: described[at].photoUrl,
  }));

  return {
    title: "Inventory",
    path: storeInventoryOptions().path,
    rows,
    total: stock.total,
    page: stock.page,
    pageSize: stock.pageSize,
    filter,
    canSearch,
    canAdjust: mayAdjust(),
  };
}
