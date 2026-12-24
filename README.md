# @elements/store-inventory

Stock counts for a store. The package records every stock movement of each
variant, holds stock for an order that is not paid yet, turns a hold into a
sale, and has a merchant page that lists the stock. No table holds a count:
every number is a sum of movements.

The package stores a variant as an id: the id of a row in another package's
table, such as `storeCatalog.variants`. It needs no other package. With
`@elements/store-catalog` each row of the inventory page shows the variant's
title, SKU and photo, and the page has a search field. With
`@elements/store-orders` an order holds and sells stock. The hooks for both
are under Hooks below.

The package holds and sells stock only when the app calls `reserve`,
`commit` and `release`. It reads no cart and no order, and a variant has 0
units available until the app calls `receive` for it.

## Integration

### Install

```bash Terminal
elements install @elements/store-inventory
```

### Config Keys

No key has to be set. Each key has a working default, listed under
Configuration.

### Setup

```ts setup/packages.ts
import * as storeInventory from "@elements/store-inventory";

storeInventory.configure({}, {
  authorize: () => true,
});
```

`authorize` returns `true` to allow an action, and `() => true` allows every
visitor. An app with sign-in returns `true` for its own staff only, such as
`() => session.isLoggedIn()` with `session` of `@elements/app`.

### Routes

The inventory page works by itself. It links to no other page, so its
template takes `data` alone.

```ts index.ts
import * as storeInventory from "@elements/store-inventory";
import inventory from "#app/pages/inventory";

app.route("/b/inventory", inventory);
app.cron("every 1m", "release expired stock holds", () => storeInventory.releaseExpired());
```

The cron line lets go of the holds of orders that were never paid, so those
units can be bought again. The package schedules nothing itself.

```ts app/pages/inventory/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/store-inventory/pages/inventory";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/inventory/template.ehtml
import "#app/shared/styles/page.css";
import type { InventoryData } from "@elements/store-inventory/pages/inventory";
import { Inventory } from "@elements/store-inventory/pages/inventory/template";

<html lang="en" (data: InventoryData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Inventory {data} />
  </body>
</html>
```

### Menu

| Path | Label | Icon |
|---|---|---|
| `/b/inventory` | Inventory | `list-checks` |

### Hooks

**`@elements/store-catalog`, through `listVariants`, `describeVariants` and
`findVariants`.** `listVariants` names every variant, so the page lists a
variant nothing has moved yet with zero units. Without it the page lists a
variant once the variant has a stock movement. Without `describeVariants` a
row shows the variant's id, and without `findVariants` the page has no
search. Add the three to the hooks of `storeInventory.configure`, with
`import * as storeCatalog from "@elements/store-catalog";`:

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

`/photos` is where the app mounts the catalog's photo router.

**`@elements/store-orders`, from its `onPlaced`, `onPaid` and `onCanceled`
hooks.** A placed order holds its units, a paid order sells them and a
canceled order lets them go. Add the three to the hooks of
`storeOrders.configure`:

```ts setup/packages.ts
  onPlaced: (order) => {
    const lines = order.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity }));

    storeInventory.reserve(order.id, lines);
  },
  onPaid: (order) => storeInventory.commit(order.id),
  onCanceled: (order) => storeInventory.release(order.id),
```

An app with no orders package calls `reserve`, `commit` and `release` from
its own order code, with the order's id.

`elements scaffold show store` describes the store scaffold, which uses this
package in `setup/packages.ts` and `app/pages/b/inventory`. Its
`app/shared/wiring.ts` also sells an order whose hold ran out before the
payment arrived, and restocks a refund.

## Exports

Server functions of `@elements/store-inventory`. `reference` is a UUID: the
id of the order the stock is for. A write that takes `at` dates its movement
at that instant, and now when `at` is left out.

| Function | What it does |
|---|---|
| `available(variantIds: string[]): Record<string, number>` | The units of each variant that can still be sold. 0 for a variant with no movements, so a new variant is sold out until its first `receive`. |
| `onHand(variantIds: string[]): Record<string, number>` | The units of each variant in the building: available plus held. |
| `receive(variantId: string, quantity: number, opts?: { note?: string; at?: Date }): void` | Adds stock that arrived. |
| `adjust(variantId: string, delta: number, opts?: { note?: string; at?: Date }): void` | Corrects the stock up or down. Throws `OutOfStockError` for a change that would take available below zero. |
| `reserve(reference: string, lines: { variantId: string; quantity: number }[], opts?: { expiresAt?: Date; at?: Date }): void` | Holds every line or none. It first lets go of the expired holds on the variants of the lines. Throws `OutOfStockError` when a line cannot be held. A second call with the same reference holds the units a second time. |
| `release(reference: string, opts?: { at?: Date }): number` | Lets go of the open holds of a reference. Returns the units let go. It puts back no unit that `commit` sold: `restock` does. |
| `commit(reference: string, opts?: { at?: Date }): number` | Turns the open holds of a reference into `sold`. Returns the units sold. After the hold expired and was let go it returns 0 and sells nothing, and the app decides what a late payment does. |
| `restock(reference: string, lines: { variantId: string; quantity: number }[], opts?: { note?: string; at?: Date }): void` | Writes a `returned` movement for each variant, for a refund. It does not check that the reference bought those units. |
| `releaseExpired(now?: Date): number` | Lets go of every hold whose time is up. Returns the number of holds let go. No job of the package calls it: the app's cron line under Routes does. |
| `stockLevels(variantIds?: string[]): StockLevel[]` | `{ variantId, onHand, available, reserved, lowStockAt, low }` for every variant with a movement, or for the given variants that have one. A variant with no movement has no entry. |
| `stockPage(filter: { variantIds?: string[]; listed?: string[]; lowOnly?: boolean }, page: number, pageSize: number): StockPage` | One page of stock levels: `{ levels, total, page, pageSize }`. A variant has a level once it has a movement, and each variant of `listed` has one from the start, of zero units. The fewest available come first, then the variant's id. A page past the last page is read as the last page. |
| `movementsOf(variantId: string, limit?: number, offset?: number): Movement[]` | The movements of a variant, newest first, then by id. The limit is 50 and the offset 0 when left out. |
| `reservationsOf(reference: string): Reservation[]` | The holds of a reference, with how each ended. |
| `inventoryQuery(query: string, lowOnly: boolean, page: number): string` | The query string of one page of the inventory page, such as `?q=mug&low=1&page=2`. Exported from `@elements/store-inventory/models`. |

A `Movement` and a `Reservation` have the columns of their tables under
Tables, without `createdAt` and `updatedAt`.

`OutOfStockError` is exported from `@elements/store-inventory` and
`@elements/store-inventory/models`. It has `variantId` and `available`, its
status code is 409, and its message can be shown to a shopper. The message
names the variant by the title the `describeVariants` hook returned: "Alder
Mug Moss is sold out." or "Only 2 of Alder Mug Moss are available."

## Hooks

Every hook may return a promise, and the package waits for it.

| Hook | Type | What it does |
|---|---|---|
| `authorize` | `(action: StoreInventoryAction) => boolean \| Promise<boolean>` | Returns `true` to allow the action. `false`, no return value and no hook refuse with `ForbiddenError`. An error the hook throws, such as `AuthError`, is thrown on unchanged. |
| `describeVariants` | `(variantIds: string[]) => VariantDescription[] \| Promise<VariantDescription[]>` | The title, SKU and photo of each variant, for the page and for the message of an `OutOfStockError`. |
| `findVariants` | `(query: string) => string[] \| Promise<string[]>` | The ids of the variants whose title or SKU matches the words typed in the page's search. |
| `listVariants` | `() => string[] \| Promise<string[]>` | The id of every variant the app sells. The page lists each of them, with zero units for a variant that has no movement. With no hook the page lists a variant once it has a movement. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in user's id. `receive`, `adjust` and `restock` store it on the movement. With no hook the movement has no user. |

```ts
interface VariantDescription {
  variantId: string;
  title: string;
  sku: string;
  photoUrl: string | null;  // the app builds it; null for no photo
}
```

## Pages

| Folder | Tag | Data type | `load` reads |
|---|---|---|---|
| `pages/inventory` | `<Inventory>` | `InventoryData` | query `q` (search words), `low` (`1` for low stock only) and `page` |

The page lists every variant the `listVariants` hook names and every
variant with a movement, 25 a page, the fewest available first: title, SKU,
available, on hand, reserved and a status of In stock, Low or Sold out. The
search, the low stock filter and the page number are in the query string of
the page's own address. Adjust opens a dialog with the units to add or take
away and a note. A title opens the movements of its variant, 25 at a time.

## Configuration

`configure(opts?: StoreInventoryOptions, hooks?: StoreInventoryHooks): void`.
An app that sets an option adds a `storeInventory` section to its
`config.jsoc` and passes `config.storeInventory` as `opts`.

| Option | Type | Default | What it sets |
|---|---|---|---|
| `lowStockAt` | `number` | `5` | A variant with this many units available, or fewer, is low. |
| `reservationMinutes` | `number` | `30` | How long `reserve` holds stock when it is given no `expiresAt`. |

## Permissions

| `StoreInventoryAction` | Guards |
|---|---|
| `Read` | The inventory page's `load`, and the `@rpc` function `variantMovements`. |
| `Adjust` | The `@rpc` function `adjustStock`, which the Adjust dialog calls. A session without it gets the list with no Adjust buttons. |

The functions under Exports do not call `authorize`. An app calls them from
its own hooks.

## Tables

Schema `storeInventory`, one migration. Each table also has `id`,
`createdAt`, `updatedAt` and a trigger that sets `updatedAt`.

| Table | Columns |
|---|---|
| `movements` | One change to the stock of a variant: `variantId` (the id of a variant in another package, no foreign key), `kind`, `quantity` (signed), `reference` (the id of an order or other record in another package, or null), `note` (null for none), `userId` (the app's user, or null), `occurredAt`. |
| `reservations` | Units held for a reference: `reference`, `variantId`, `quantity` (above zero), `reservedAt`, `expiresAt` (after `reservedAt`), `status`, `endedAt` (null while open). |

The units on hand are the sum of the `received`, `adjusted`, `sold` and
`returned` movements of a variant. The units available are the sum of all of
its movements. A hold writes `reserved` with minus the quantity, and letting
a hold go writes `released` with plus the quantity. A sale writes `released`
with plus the quantity and `sold` with minus the quantity.

The database enforces these rules:

- Each kind has its sign: `received`, `released` and `returned` are above
  zero, `reserved` and `sold` are below zero, and `adjusted` is either and
  never zero.
- A `reserved`, `released`, `sold` or `returned` movement has a `reference`.
- A trigger refuses a write that would leave the movements of a variant
  summing to less than zero. It first takes a lock on the variant that lasts
  until the transaction ends. `reserve` and a negative `adjust` take the
  same lock before they check, so two buyers cannot both hold the last unit.
- A movement is never updated. A correction is a new movement.

## Enums

| Postgres type | TypeScript enum | Values |
|---|---|---|
| `storeInventory.movementKind` | `MovementKind` | `received`, `adjusted`, `reserved`, `released`, `sold`, `returned` |
| `storeInventory.reservationStatus` | `ReservationStatus` | `open`, `committed`, `released` |
