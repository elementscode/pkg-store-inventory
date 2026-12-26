![The inventory page: each product variant with its SKU and the units available, on hand and held for orders, lowest stock first.](.github/store-inventory.png)

# @elements/store-inventory

Stock counts for a store. The package records every stock movement of each
variant, holds stock for an unpaid order, turns a hold into a sale, and has
a merchant page that lists the stock. A variant is the id of a row in
another package's table, such as `storeCatalog.variants`.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/store-inventory
```

Or tell your agent to add `@elements/store-inventory` to your app.

The app calls `reserve`, `commit` and `release` to hold, sell and let go of
stock, and `receive` to put a variant's units in stock.

## Integration

### Install

```bash Terminal
elements install @elements/store-inventory
```

### Config Keys

No key has to be set. Configuration lists the two optional keys.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as storeInventory from "@elements/store-inventory";
import { StoreInventoryAction } from "@elements/store-inventory/models";

storeInventory.configure({}, {
  authorize: (action) => {
    switch (action) {
      case StoreInventoryAction.Read:
      case StoreInventoryAction.Adjust:
        auth.requireRoles(["staff"]);

        return true;

      default:
        return false;
    }
  },
});
```

`authorize` is required. This one allows a user who holds the `staff` role
to read the stock and adjust it. The package refuses a person who is not
signed in before it asks the hook.

### Routes

```ts index.ts
import * as storeInventory from "@elements/store-inventory";
import inventory from "#app/pages/inventory";

app.route("/b/inventory", inventory);
app.cron("every 1m", "release expired stock holds", () => storeInventory.releaseExpired());
```

The cron line lets go of the holds of orders that were never paid. No job
of the package does.

```ts app/pages/inventory/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/store-inventory/pages/inventory";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/inventory/template.ehtml
import "./style.css";
import type { InventoryData } from "@elements/store-inventory/pages/inventory";
import { Inventory } from "@elements/store-inventory/pages/inventory/template";

<html lang="en" (data: InventoryData)>
  <head><title>{data.title}</title></head>
  <body>
    <Inventory {data} />
  </body>
</html>
```

```css app/pages/inventory/style.css
@import "#app/shared/styles/page.css";
```

`<Inventory>` takes no `links`.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/b/inventory` | Inventory | `list-checks` |

### Hooks

No other hook is required. `currentUserId` is under Hooks.

**`@elements/store-catalog`.** Add these three to the hooks of
`storeInventory.configure`. Without `listVariants` the page lists a variant
only once it has a stock movement, without `describeVariants` a row shows
the variant's id, and without `findVariants` the page has no search.
`/photos` is the path of the catalog's photo router.

```ts setup/packages.ts
  describeVariants: (variantIds) => {
    return storeCatalog.variantsById(variantIds).map((variant) => ({
      variantId: variant.variantId,
      title: `${variant.productTitle} ${variant.variantTitle}`.trim(),
      sku: variant.sku,
      photoUrl: variant.photoId ? `/photos/${variant.photoId}?v=${variant.photoVersion}` : null,
    }));
  },
  findVariants: (query) => storeCatalog.findVariantIds(query),
  listVariants: () => storeCatalog.allVariants().map((variant) => variant.variantId),
```

**`@elements/store-orders`.** Add these three to the hooks of
`storeOrders.configure`. A placed order holds its units, a paid order sells
them and a canceled order lets them go. An app with no orders package calls
the same three functions from its own order code, with the order's id.

```ts setup/packages.ts
  onPlaced: (order) => {
    const lines = order.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity }));

    storeInventory.reserve(order.id, lines);
  },
  onPaid: (order) => storeInventory.commit(order.id),
  onCanceled: (order) => storeInventory.release(order.id),
```

`elements scaffold show store` describes an app with
`@elements/store-inventory`. Its `app/shared/wiring.ts` also sells an order
whose hold ran out before the payment arrived, and restocks a refund.

## Exports

Server functions of `@elements/store-inventory`. `reference` is a UUID: the
id of the order the stock is for. The page's `load` and the two `@rpc`
functions under Permissions each check access themselves.

| Function | What it does | Access |
|---|---|---|
| `available(variantIds: string[]): Record<string, number>` | The units of each variant that can still be sold. 0 for a variant with no movements. | the caller authorizes |
| `onHand(variantIds: string[]): Record<string, number>` | Available plus held. | the caller authorizes |
| `receive(variantId: string, quantity: number, opts?: { note?: string; at?: Date }): void` | Adds stock that arrived. | the caller authorizes |
| `adjust(variantId: string, delta: number, opts?: { note?: string; at?: Date }): void` | Corrects the stock up or down. Throws `OutOfStockError` for a change that would take available below zero. | the caller authorizes |
| `reserve(reference: string, lines: { variantId: string; quantity: number }[], opts?: { expiresAt?: Date; at?: Date }): void` | Holds every line or none. Throws `OutOfStockError` when a line cannot be held. A second call with the same reference holds the units a second time. | the caller authorizes |
| `release(reference: string, opts?: { at?: Date }): number` | Lets go of the open holds of a reference and returns the units let go. It puts back no unit that `commit` sold: `restock` does. | the caller authorizes |
| `commit(reference: string, opts?: { at?: Date }): number` | Turns the open holds of a reference into `sold` and returns the units sold. After the hold expired and was let go it returns 0 and sells nothing, and the app decides what a late payment does. | the caller authorizes |
| `restock(reference: string, lines: { variantId: string; quantity: number }[], opts?: { note?: string; at?: Date }): void` | Writes a `returned` movement for each variant, for a refund. It does not check that the reference bought those units. | the caller authorizes |
| `releaseExpired(now?: Date): number` | Lets go of every hold whose time is up and returns the number of holds. | the caller authorizes |
| `stockLevels(variantIds?: string[]): StockLevel[]` | `{ variantId, onHand, available, reserved, lowStockAt, low }` for every variant with a movement, or for the given variants that have one. | the caller authorizes |
| `stockPage(filter: { variantIds?: string[]; listed?: string[]; lowOnly?: boolean }, page: number, pageSize: number): StockPage` | `{ levels, total, page, pageSize }`, the fewest available first. Each variant of `listed` has a level of zero units before its first movement. | the caller authorizes |
| `movementsOf(variantId: string, limit?: number, offset?: number): Movement[]` | The movements of a variant, newest first. The limit is 50 when left out. | the caller authorizes |
| `reservationsOf(reference: string): Reservation[]` | The holds of a reference, with how each ended. | the caller authorizes |
| `inventoryQuery(query: string, lowOnly: boolean, page: number): string` | The query string of the inventory page, such as `?q=mug&low=1&page=2`. Exported from `@elements/store-inventory/models`. | reads no stored data |

The maximum of a `quantity` and of a `delta`, up or down, is 1,000,000
units, the constant `MOST_UNITS` of `@elements/store-inventory/models`. A
larger number throws a `ValidationError`, and so does the `@rpc` function
`adjustStock`.

A `Movement` and a `Reservation` have the columns of their tables.
`OutOfStockError` has `variantId` and `available`, and its status code is
409. Its message can be shown to a shopper and names the variant by the
title `describeVariants` returned: "Only 2 of Alder Mug Moss are available."

## Hooks

The package awaits every hook.

| Hook | Type | What it does |
|---|---|---|
| `authorize` | `(action: StoreInventoryAction) => boolean \| Promise<boolean>` | Only `true` allows the action. Any other value and no hook throw `ForbiddenError`. An error the hook throws is thrown on unchanged. |
| `describeVariants` | `(variantIds: string[]) => VariantDescription[] \| Promise<VariantDescription[]>` | `{ variantId, title, sku, photoUrl }` of each variant, for the page and for the message of an `OutOfStockError`. `photoUrl` is null for no photo. |
| `findVariants` | `(query: string) => string[] \| Promise<string[]>` | The ids of the variants that match the page's search. |
| `listVariants` | `() => string[] \| Promise<string[]>` | The id of every variant the app sells. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in user's id, which `receive`, `adjust` and `restock` store on the movement. |

## Pages

`pages/inventory` reads the queries `q`, `low` (`1` for low stock only) and
`page`, and lists 25 variants a page.

## Configuration

`configure(opts?: StoreInventoryOptions, hooks?: StoreInventoryHooks): void`.
An app that sets an option adds a `storeInventory` section to its
`config.jsoc` and passes `config.storeInventory` as `opts`.

| Option | Default | What it sets |
|---|---|---|
| `lowStockAt` | `5` | A variant with this many units available, or fewer, is low. |
| `reservationMinutes` | `30` | How long `reserve` holds stock when it is given no `expiresAt`. |

## Permissions

| `StoreInventoryAction` | Guards |
|---|---|
| `Read` | The inventory page's `load`, and the `@rpc` function `variantMovements`. |
| `Adjust` | The `@rpc` function `adjustStock` of the Adjust dialog, which also asks `Read` because it returns the variant's stock. The maximum length of its note is 500 characters, and a longer note is cut. A session without it gets the list with no Adjust buttons. |

## Tables

Schema `storeInventory`. Each table also has `id`, `createdAt` and
`updatedAt`. No table holds a count: every number is a sum of movements.

| Table | Columns |
|---|---|
| `movements` | `variantId` (no foreign key), `kind`, `quantity` (signed), `reference` (null for `received` and `adjusted`), `note`, `userId`, `occurredAt`. A movement is never updated. |
| `reservations` | `reference`, `variantId`, `quantity`, `reservedAt`, `expiresAt`, `status`, `endedAt` (null while open). |

The units available are the sum of all of a variant's movements, and the
units on hand are the sum without `reserved` and `released`. A hold writes
`reserved` with minus the quantity, and letting a hold go writes `released`
with plus the quantity. A sale writes `released` with plus the quantity and
`sold` with minus the quantity. A trigger refuses a write that would leave
the movements of a variant summing to less than zero, so two buyers cannot
both hold the last unit.

## Values

| Column | TypeScript enum | Values |
|---|---|---|
| `movements.kind` | `MovementKind` | `received`, `adjusted`, `reserved`, `released`, `sold`, `returned` |
| `reservations.status` | `ReservationStatus` | `open`, `committed`, `released` |
