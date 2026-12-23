import { authorize } from "./configure";
import { Movement, StockLevel, StoreInventoryAction } from "./models";
import { adjust, movementsOf, stockLevels } from "./services";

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
 * The last hundred movements of a variant, newest first, for the history
 * the inventory page opens.
 *
 * @rpc
 */
export function variantMovements(variantId: string): Movement[] {
  authorize(StoreInventoryAction.Read);

  return movementsOf(variantId, 100);
}
