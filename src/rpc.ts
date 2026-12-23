import { authorize } from "./configure";
import { MovementPage, StockLevel, StoreInventoryAction } from "./models";
import { adjust, movementsOf, stockLevels } from "./services";

/** How many movements the history reads at a time. */
const HISTORY_PAGE_SIZE = 25;

/**
 * Changes the stock of a variant by a number of units, with a note, from
 * the Adjust dialog. Returns the stock of the variant after the change.
 *
 * @rpc
 */
export function adjustStock(variantId: string, delta: number, note: string): StockLevel {
  authorize(StoreInventoryAction.Adjust);

  adjust(variantId, delta, { note });

  return stockLevels([variantId])[0];
}

/**
 * Twenty five movements of a variant, newest first, after skipping offset
 * of them, for the history the inventory page opens. more is whether older
 * movements are left, which it learns by reading one row past the page.
 *
 * @rpc
 */
export function variantMovements(variantId: string, offset: number = 0): MovementPage {
  authorize(StoreInventoryAction.Read);

  const skipped = Math.max(0, Math.floor(offset) || 0);
  const movements = movementsOf(variantId, HISTORY_PAGE_SIZE + 1, skipped);

  return {
    movements: movements.slice(0, HISTORY_PAGE_SIZE),
    more: movements.length > HISTORY_PAGE_SIZE,
  };
}
