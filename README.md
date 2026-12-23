# @elements/store-inventory

Stock per variant for an Elements store. The package keeps a ledger of stock
movements, holds stock for an order that is not paid yet, turns a hold into a
sale, and adds a merchant page that lists the stock of every variant. No
table holds a count: every number is a sum of movements.

It imports `@elements/app` and `@elements/ui` only. A variant is the id of a
row in another package, such as `storeCatalog.variants`, and an app connects
the two with hooks.

## Tables

The tables are in the `storeInventory` Postgres schema. The build applies the
migration in `src/migrations/` when the app installs the package.

| Table | Columns |
|---|---|
| `storeInventory.movements` | One change to the stock of a variant: `variantId` (the id of a variant in another package, no foreign key), `kind` (`storeInventory.movementKind`), `quantity` (signed), `reference` (the id of an order or other record in another package, or null), `note` (null for none), `userId` (the app's user, or null), `occurredAt`. |
| `storeInventory.reservations` | Units held for a reference: `reference`, `variantId`, `quantity` (above zero), `reservedAt`, `expiresAt` (after `reservedAt`), `status` (`storeInventory.reservationStatus`), `endedAt` (null while open, set once committed or released). |

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `storeInventory.movementKind` | `MovementKind` | `received`, `adjusted`, `reserved`, `released`, `sold`, `returned` |
| `storeInventory.reservationStatus` | `ReservationStatus` | `open`, `committed`, `released` |

The units on hand are the sum of the `received`, `adjusted`, `sold` and
`returned` movements of a variant. The units available are the sum of all of
its movements. A hold writes `reserved` with minus the quantity. Letting a
hold go writes `released` with plus the quantity. A sale writes `released`
with plus the quantity and `sold` with minus the quantity, so the available
units stay the same and the units on hand go down.

What the database holds:

- A check gives each kind its sign: `received`, `released` and `returned`
  are above zero, `reserved` and `sold` are below zero, and `adjusted` is
  either and never zero.
- A `reserved`, `released`, `sold` or `returned` movement has a `reference`.
- A trigger refuses a write that would leave the movements of a variant
  summing to less than zero. Before it sums, it takes a lock on the variant
  that lasts until the transaction ends, so two writes for one variant run
  one after the other. `reserve` and a negative `adjust` take the same lock
  before they check, which is why two buyers cannot both hold the last unit.
- A movement is never updated. A correction is a new movement.

## configure

Call it in the app's `setup/packages.ts`.

```ts
import config from "#config";
import * as storeInventory from "@elements/store-inventory";
import { StoreInventoryAction } from "@elements/store-inventory";

storeInventory.configure(config.storeInventory, {
  authorize: (action) => {
    switch (action) {
      case StoreInventoryAction.Read:
        return hasRole("staff");

      case StoreInventoryAction.Adjust:
        return hasRole("admin");
    }

    return false;
  },
  describeVariants: (variantIds) => {
    return variantsById(variantIds).map((variant) => ({
      variantId: variant.variantId,
      title: `${variant.productTitle} ${variant.variantTitle}`.trim(),
      sku: variant.sku,
      photoUrl: variant.photoUrl,
    }));
  },
  currentUserId: () => (session.isLoggedIn() ? session.userId() : null),
});
```

| Option | Type | Default | What it sets |
|---|---|---|---|
| `path` | `string` | `"/inventory"` | The path the app routes the inventory page at. |
| `lowStockAt` | `number` | `5` | A variant with this many units available, or fewer, is low. |
| `reservationMinutes` | `number` | `30` | How long `reserve` holds stock when it is given no `expiresAt`. |

| Hook | Type | What it does |
|---|---|---|
| `authorize` | `(action: StoreInventoryAction) => boolean \| Promise<boolean>` | Returns `true` to allow the action. Anything else refuses with a `ForbiddenError`: `false`, no return value, or no hook. An error the hook throws, such as an `AuthError` that sends a signed-out person to sign in, passes through. The page's `load` and the two `@rpc` functions call it first and wait for its answer. |
| `describeVariants` | `(variantIds: string[]) => VariantDescription[] \| Promise<VariantDescription[]>` | The title, SKU and photo of each variant (`{ variantId, title, sku, photoUrl: string \| null }`), for the page and for the message of an `OutOfStockError`. A variant it leaves out is shown by its id. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in user. `receive`, `adjust` and `restock` store it on the movement. With no hook the movement has no user. |

Every hook may be async. The package waits for each one.

| `StoreInventoryAction` | Guards |
|---|---|
| `Read` | The inventory page's `load`, and `variantMovements`. |
| `Adjust` | `adjustStock`, the function behind the Adjust dialog. |

The stock functions below do not call `authorize`. An app calls them from its
own hooks, such as the orders package's `onPlaced` and `onPaid`.

## Functions

All are server functions, exported from `@elements/store-inventory`. Each
write that takes `at` uses it as the instant of the movement, so a seed can
write dated history. Left out, it is now.

| Function | What it does |
|---|---|
| `available(variantIds: string[]): Record<string, number>` | The units of each variant that can still be sold. 0 for a variant with no movements. |
| `onHand(variantIds: string[]): Record<string, number>` | The units of each variant in the building: available plus held. |
| `receive(variantId: string, quantity: number, opts?: { note?: string; at?: Date }): void` | Adds stock that arrived. |
| `adjust(variantId: string, delta: number, opts?: { note?: string; at?: Date }): void` | Corrects the stock up or down. Throws `OutOfStockError` for a change that would take available below zero. |
| `reserve(reference: string, lines: { variantId: string; quantity: number }[], opts?: { expiresAt?: Date; at?: Date }): void` | Holds every line or none. It first lets go of the expired holds on the variants it touches. Throws `OutOfStockError` when a line cannot be held. |
| `release(reference: string, opts?: { at?: Date }): number` | Lets go of the open holds of a reference. Returns the units let go. |
| `commit(reference: string, opts?: { at?: Date }): number` | Turns the open holds of a reference into `sold`. Returns the units sold, which is 0 when the hold had expired and was let go. |
| `restock(reference: string, lines: { variantId: string; quantity: number }[], opts?: { note?: string; at?: Date }): void` | Writes a `returned` movement per variant, for a refund. |
| `releaseExpired(now?: Date): number` | Lets go of every hold whose time is up, for a job the app schedules. Returns the number of holds let go. |
| `stockLevels(variantIds?: string[]): StockLevel[]` | `{ variantId, onHand, available, reserved, lowStockAt, low }` for every variant with a movement, or for the given variants. |
| `movementsOf(variantId: string, limit?: number): Movement[]` | The movements of a variant, newest first. The limit is 50 when left out. |
| `reservationsOf(reference: string): Reservation[]` | The holds of a reference, with how each ended. |

`reference` is a uuid: the id of the order the stock is for. `reserve` and
`commit` run the same few queries whatever the number of lines.

`OutOfStockError` is exported from `@elements/store-inventory` and
`@elements/store-inventory/models`. It has `variantId` and `available`, its
status code is 409, and its message is safe to show a shopper:
"Alder Mug / Moss is sold out." or "Only 2 of Alder Mug / Moss are
available."

The `@rpc` functions the page calls are in `src/rpc.ts`:
`adjustStock(variantId: string, delta: number, note: string): StockLevel` and
`variantMovements(variantId: string): Movement[]`.

## Pages

| Folder | Tag | Data type | Route it at | `load` reads | Menu label | Icon |
|---|---|---|---|---|---|---|
| `pages/inventory` | `<Inventory>` | `InventoryData` | `/inventory` | query `q` (search words) and `low` (`1` for low stock only) | Inventory | `list-checks` |

The page lists every variant that has a movement: title, SKU, on hand,
reserved, available and a status of In stock, Low or Sold out. The search
and the Low stock only switch narrow the list in the browser. Adjust opens a
dialog with the units to add or take away and a note. A title opens the
movements of its variant in a sheet. A session the `authorize` hook does not
allow `Adjust` gets the list without the Adjust buttons.

A variant appears once it has a movement, so an app receives stock for a new
variant with `receive`.

```ts
// app/pages/inventory/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/store-inventory/pages/inventory";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml
// app/pages/inventory/template.ehtml
import type { InventoryData } from "@elements/store-inventory/pages/inventory";
import { Inventory } from "@elements/store-inventory/pages/inventory/template";

<html lang="en" (data: InventoryData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <main class="page-shell">
      <Inventory {data} />
    </main>
  </body>
</html>
```

## Connecting it to orders and the catalog

```ts
// in the orders package's hooks
onPlaced: (order) => storeInventory.reserve(order.id, order.lines),
onPaid: (order) => storeInventory.commit(order.id),
onCanceled: (order) => storeInventory.release(order.id),

// in the catalog package's hooks
availability: (variantIds) => storeInventory.available(variantIds),
```
