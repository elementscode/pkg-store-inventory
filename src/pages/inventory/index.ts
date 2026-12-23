import { Request, Response } from "@elements/app";
import { authorize, describeVariants, storeInventoryOptions } from "../../configure";
import { StockLevel, StoreInventoryAction } from "../../models";
import { stockLevels } from "../../services";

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
 * <title>. path is where the app routes the page. rows is every variant
 * that has a movement, in the order of its title. filter starts from the
 * `q` and `low` of the query string. canAdjust is whether the current
 * session may change stock: without it the page only lists.
 */
export interface InventoryData {
  title: string;
  path: string;
  rows: InventoryRow[];
  filter: InventoryFilter;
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

/* Every variant that has a movement, with its title, SKU and photo. */
function inventoryRows(): InventoryRow[] {
  const levels = stockLevels();
  const described = describeVariants(levels.map((level) => level.variantId));

  const rows = levels.map((level, at) => ({
    ...level,
    title: described[at].title,
    sku: described[at].sku,
    photoUrl: described[at].photoUrl,
  }));

  return rows.sort((a, b) => a.title.localeCompare(b.title) || a.sku.localeCompare(b.sku));
}

/**
 * Loads the inventory page. It reads `q`, the search words, and `low`,
 * which is "1" for low stock only, from the query string. It has a route's
 * signature, so an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InventoryData {
  authorize(StoreInventoryAction.Read);

  return {
    title: "Inventory",
    path: storeInventoryOptions().path,
    rows: inventoryRows(),
    filter: {
      query: String(req.query.q ?? ""),
      lowOnly: req.query.low === "1",
    },
    canAdjust: mayAdjust(),
  };
}
