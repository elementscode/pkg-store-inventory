# @elements/store-inventory

Stock per variant for an Elements store. The package keeps a ledger of stock
movements, holds stock for an order that is not paid yet, turns a hold into a
sale, and adds a merchant page that lists the stock of the variants one page
at a time. No table holds a count: every number is a sum of movements.

It imports `@elements/app` and `@elements/ui` only. A variant is the id of a
row in another package, such as `storeCatalog.variants`, and an app connects
the two with hooks.

## Integration

Each example below is copied from the store scaffold, which builds with
this package. Names that start with `#app/` are that scaffold's own files.

### Install

```bash Terminal
elements install @elements/store-inventory
```

The build applies the package's migration, which creates the
`storeInventory` schema.

### Config Keys

```jsoc config.jsoc
storeInventory: {
  lowStockAt: 5,
  reservationMinutes: 30,
},
```

No key is a secret and each has a default, listed under Configuration, so the
same block serves development and production.

### Setup

```ts setup/packages.ts
import config from "#config";
import * as storeInventory from "@elements/store-inventory";
import { authorizeInventory } from "#app/shared/store-guard";
import { currentUserId, describeVariants, findVariants } from "#app/shared/wiring";

// Inventory counts variants by id, and asks the catalog what they are called.
storeInventory.configure(config.storeInventory, {
  authorize: authorizeInventory,
  describeVariants,
  findVariants,
  currentUserId,
});
```

The `authorize` hook returns `true` to allow an action. The store scaffold keeps
one row of roles for each action:

```ts app/shared/store-guard.ts
import * as auth from "@elements/auth";
import { StoreInventoryAction } from "@elements/store-inventory/models";
import { STAFF } from "./access";

const ANYONE = "anyone";
const SIGNED_IN = "signed in";

type Rule = string[] | typeof ANYONE | typeof SIGNED_IN;

const INVENTORY: Record<StoreInventoryAction, Rule> = {
  [StoreInventoryAction.Read]: STAFF,
  [StoreInventoryAction.Adjust]: STAFF,
};

/* True when the current session passes a rule. It throws when it does not. */
function passes(rule: Rule): boolean {
  if (rule === ANYONE) {
    return true;
  }

  if (rule === SIGNED_IN) {
    auth.requireUser();

    return true;
  }

  auth.requireRoles(rule);

  return true;
}

/** @server */
export function authorizeInventory(action: StoreInventoryAction): boolean {
  return passes(INVENTORY[action]);
}
```

`STAFF` is `["staff"]`, exported from the app's `app/shared/access.ts`.
`auth.requireUser` and `auth.requireRoles` are functions of `@elements/auth`.
They throw `AuthError` when nobody is signed in and `ForbiddenError` when a
role is missing. `ANYONE` and `SIGNED_IN` are for the actions of the app's
other store packages, whose tables are in the same file.

### Routes

```ts index.ts
import * as storeInventory from "@elements/store-inventory";
import inventory from "#app/pages/b/inventory";

app.route("/b/inventory", inventory);

// A hold on stock lasts as long as a payment page does. This lets go of the
// holds of shoppers who never came back, so the units can be bought again.
app.cron("every 1m", "release expired stock holds", () => storeInventory.releaseExpired());
```

The app's `index.ts` decides the path, and the package does not know it.
The wrapper page calls the package's `load` and puts the package's template
in the app's layout. The inventory page links to no other page, so its
template takes `data` alone:

```ts app/pages/b/inventory/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/store-inventory/pages/inventory";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    // The heading is the page's name in the sidebar.
    data: { ...load(req, res), title: "Inventory" },
  });
}
```

```ehtml app/pages/b/inventory/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { InventoryData } from "@elements/store-inventory/pages/inventory";
import { Inventory } from "@elements/store-inventory/pages/inventory/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-b-inventory" (
  shell: Shell = { sidebarOpen: true, userName: "", owner: false },
  data: InventoryData,
)>
  <head>
    <title>{data.title} | Store</title>
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="inventory">
      <Inventory {data} />
    </SiteLayout>
  </body>
</html>
```

### Menu

The menu is the `AREAS` list of the app's
`app/shared/templates/site-layout/index.ehtml`. The inventory's entry:

```ts app/shared/templates/site-layout/index.ehtml
{ page: "inventory", label: "Inventory", href: "/b/inventory", icon: "list-checks" },
```

### Hooks

The functions below are in the store scaffold's `app/shared/wiring.ts`, which
imports each package under its name:

```ts app/shared/wiring.ts
import * as auth from "@elements/auth";
import * as storeCatalog from "@elements/store-catalog";
import type { VariantSummary } from "@elements/store-catalog/models";
import * as storeInventory from "@elements/store-inventory";
import { OutOfStockError } from "@elements/store-inventory";
import type { VariantDescription } from "@elements/store-inventory/models";
import type { Order } from "@elements/store-orders/models";
import { photo } from "#app/shared/links";
```

**`@elements/store-catalog`, through `describeVariants` and `findVariants`.**
The inventory stores a variant's id. The catalog knows the variant's title,
SKU and photo, and searches them. The hook is the app's code, so it writes
the photo's address with the `photo` function of the app's
`app/shared/links.ts`, which holds the path the app mounts the catalog's
photo router at:

```ts app/shared/wiring.ts
/* "Round Dutch Oven, 5.5 qt / Moss", or the product's title alone when it has no options. */
function fullTitle(variant: VariantSummary): string {
  if (variant.variantTitle === "") {
    return variant.productTitle;
  }

  return `${variant.productTitle}, ${variant.variantTitle}`;
}

/* The address of a variant's photo, or null for a variant with none. */
function photoUrlOf(variant: VariantSummary): string | null {
  if (variant.photoId === null || variant.photoVersion === null) {
    return null;
  }

  return photo(variant.photoId, variant.photoVersion);
}

export function findVariants(query: string): string[] {
  return storeCatalog.findVariantIds(query);
}

export function describeVariants(variantIds: string[]): VariantDescription[] {
  return storeCatalog.variantsById(variantIds).map((variant) => {
    return {
      variantId: variant.variantId,
      title: fullTitle(variant),
      sku: variant.sku,
      photoUrl: photoUrlOf(variant),
    };
  });
}
```

The catalog asks the inventory in return: its `availability` hook is
`(variantIds) => storeInventory.available(variantIds)`.

**`@elements/auth`, through `currentUserId`.** `receive`, `adjust` and
`restock` store the signed-in user's id on the movement they write:

```ts app/shared/wiring.ts
export function currentUserId(): string | null {
  return auth.currentUser()?.id ?? null;
}
```

**`@elements/store-orders`, from its `onPlaced`, `onPaid`, `onCanceled` and
`onRefunded` hooks.** A placed order holds its units, a paid order sells
them, a canceled order lets them go, and a refund puts units back when its
`restocked` is true. The store scaffold passes `holdStock` as
`onPlaced` and `orderCanceled` as `onCanceled`, calls `sellStock` in its
`onPaid` hook, and calls `storeInventory.restock` in its `onRefunded` hook:

```ts app/shared/wiring.ts
/** An order was placed and is not paid yet: its units are held for the life of the payment. */
export function holdStock(order: Order): void {
  const lines = order.lines.map((line) => {
    return { variantId: line.variantId, quantity: line.quantity };
  });

  storeInventory.reserve(order.id, lines, { at: order.placedAt });
}

/*
 * The held units of an order become sold. A payment that arrives after the
 * hold ran out finds nothing held, so the units are held again and sold. If
 * someone else bought the last one in between, the order stays paid and the
 * shelf stays as it is: the merchant sees an order they cannot ship in full
 * and refunds the line.
 */
function sellStock(order: Order, at: Date): void {
  if (storeInventory.commit(order.id, { at }) > 0) {
    return;
  }

  try {
    holdStock(order);
    storeInventory.commit(order.id, { at });
  } catch (error) {
    if (!(error instanceof OutOfStockError)) {
      throw error;
    }
  }
}

/** An unpaid order was canceled: its held units are let go. */
export function orderCanceled(order: Order): void {
  storeInventory.release(order.id);
}
```

The README of `@elements/store-orders` shows the `onPaid` and `onRefunded`
hooks in full.

**`@elements/store-cart` and `@elements/metrics-store`.** The cart's
`resolveLines` hook calls `storeInventory.available` for how many of each
line can be bought, and the metrics' `stock` hook calls
`storeInventory.stockLevels()`. Each package's README shows its hook.

## Tables

The tables are in the `storeInventory` Postgres schema. The build applies the
migration in `src/migrations/` when the app installs the package.

| Table | Columns |
|---|---|
| `storeInventory.movements` | One change to the stock of a variant: `variantId` (the id of a variant in another package, no foreign key), `kind` (`storeInventory.movementKind`), `quantity` (signed), `reference` (the id of an order or other record in another package, or null), `note` (null for none), `userId` (the app's user, or null), `occurredAt`. |
| `storeInventory.reservations` | Units held for a reference: `reference`, `variantId`, `quantity` (above zero), `reservedAt`, `expiresAt` (after `reservedAt`), `status` (`storeInventory.reservationStatus`), `endedAt` (null while open, set once committed or released). |

Each table also has `id`, `createdAt` and `updatedAt`, and a trigger that
sets `updatedAt` on an update. A movement is never updated, so its
`updatedAt` stays equal to its `createdAt`.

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

## Enums

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `storeInventory.movementKind` | `MovementKind` | `received`, `adjusted`, `reserved`, `released`, `sold`, `returned` |
| `storeInventory.reservationStatus` | `ReservationStatus` | `open`, `committed`, `released` |

## Configuration

`configure(opts?: StoreInventoryOptions, hooks?: StoreInventoryHooks): void`
is called in the app's `setup/packages.ts`. "Integration" above shows the
call.

| Option | Type | Default | What it sets |
|---|---|---|---|
| `lowStockAt` | `number` | `5` | A variant with this many units available, or fewer, is low. |
| `reservationMinutes` | `number` | `30` | How long `reserve` holds stock when it is given no `expiresAt`. |

## Hooks

| Hook | Type | What it does |
|---|---|---|
| `authorize` | `(action: StoreInventoryAction) => boolean \| Promise<boolean>` | Returns `true` to allow the action. Anything else refuses with a `ForbiddenError`: `false`, no return value, or no hook. An error the hook throws, such as an `AuthError` that sends a signed-out person to sign in, passes through. The page's `load` and the two `@rpc` functions call it first and wait for its answer. |
| `describeVariants` | `(variantIds: string[]) => VariantDescription[] \| Promise<VariantDescription[]>` | The title, SKU and photo of each variant (`{ variantId, title, sku, photoUrl: string \| null }`), for the page and for the message of an `OutOfStockError`. A variant it leaves out is shown by its id. |
| `findVariants` | `(query: string) => string[] \| Promise<string[]>` | The ids of the variants whose title or SKU matches the words typed in the page's search. The titles belong to the app, so the app searches them and the page reads the stock of those ids. With no hook the page has no search field. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in user. `receive`, `adjust` and `restock` store it on the movement. With no hook the movement has no user. |

Every hook may be async. The package waits for each one. It calls each hook
in one function, and that function is an `Async` function behind a
`@redirect` build tag: `authorize` runs `authorizeAsync`, `describeVariants`
runs `describeVariantsAsync`, `findVariants` runs `findVariantsAsync` and
`actingUserId` runs `actingUserIdAsync`, which calls `currentUserId`. The
build awaits every call, up to the route.

## Permissions

| `StoreInventoryAction` | Guards |
|---|---|
| `Read` | The inventory page's `load`, and `variantMovements`. |
| `Adjust` | `adjustStock`, the function behind the Adjust dialog. |

The stock functions below do not call `authorize`. An app calls them from its
own hooks, such as the orders package's `onPlaced` and `onPaid`.

## Exports

All are server functions, exported from `@elements/store-inventory`. Each
write that takes `at` dates its movement at that instant, so a seed can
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
| `stockPage(filter: { variantIds?: string[]; lowOnly?: boolean }, page: number, pageSize: number): StockPage` | One page of stock levels: `{ levels, total, page, pageSize }`. `total` counts the variants the filter keeps. The fewest available come first, then the variant's id. A page past the last one is read as the last one. |
| `movementsOf(variantId: string, limit?: number, offset?: number): Movement[]` | The movements of a variant, newest first, then by id. The limit is 50 and the offset 0 when left out. |
| `inventoryQuery(query: string, lowOnly: boolean, page: number): string` | The link to one page of the inventory page: a query string with `q`, `low` and `page`, such as `?q=mug&low=1&page=2`, which the browser resolves against the address the page is at. With no search, no filter and page 1 it is `?`. |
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
`variantMovements(variantId: string, offset?: number): MovementPage`, which
returns 25 movements after the offset as `{ movements, more }`.

## Pages

| Folder | Tag | Data type | Route | `load` reads |
|---|---|---|---|---|
| `pages/inventory` | `<Inventory>` | `InventoryData` | `/b/inventory` in the store scaffold | query `q` (search words), `low` (`1` for low stock only) and `page` |

The menu entry and the wrapper page are under "Integration".

The page lists the variants that have a movement, 25 to a page, the ones
with the fewest units available first: title, SKU, available, on hand,
reserved and a status of In stock, Low or Sold out. `load` reads one page
and a count. The search and the Low stock only box are a form with no
`action`, which puts `q` and `low` in the query string of the address the
page is at. The page numbers and "Clear the filters" are query strings too,
so the page writes no path and its template takes no `links`. The search asks the `findVariants` hook for the ids
that match and reads the stock of those ids. Adjust opens a dialog with the
units to add or take away and a note, and a change the store refuses is said
under the field. A title opens the movements of its variant in a sheet, 25
at a time, with Show more for older ones. A session the `authorize` hook
does not allow `Adjust` gets the list without the Adjust buttons.

A variant appears once it has a movement, so an app receives stock for a new
variant with `receive`.
