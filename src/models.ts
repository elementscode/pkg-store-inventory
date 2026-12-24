import { AppError } from "@elements/app";

/** What a person can do in the inventory. The app's authorize hook is given one. */
export enum StoreInventoryAction {
  /** Open the inventory page and read the stock and the movement history of a variant. */
  Read,

  /** Change the stock of a variant from the Adjust dialog. */
  Adjust,
}

/**
 * What a movement did to the stock of a variant. The values are the ones
 * the check constraint movementsKindCheck allows in
 * storeInventory.movements.kind, and a test compares the two lists.
 * Received is stock that arrived. Adjusted is a correction after a count,
 * up or down. Reserved holds units for an order that is not paid yet, and
 * released lets held units go. Sold takes units out for a paid order.
 * Returned puts units back after a refund.
 */
export enum MovementKind {
  Received = "received",
  Adjusted = "adjusted",
  Reserved = "reserved",
  Released = "released",
  Sold = "sold",
  Returned = "returned",
}

/** Every kind of movement. */
export const MOVEMENT_KINDS: MovementKind[] = [
  MovementKind.Received,
  MovementKind.Adjusted,
  MovementKind.Reserved,
  MovementKind.Released,
  MovementKind.Sold,
  MovementKind.Returned,
];

/**
 * Where a reservation stands. The values are the ones the check constraint
 * reservationsStatusCheck allows in storeInventory.reservations.status, and
 * a test compares the two lists. Open still holds its units. Committed
 * became a sale. Released let its units go, because the order was canceled
 * or the hold expired.
 */
export enum ReservationStatus {
  Open = "open",
  Committed = "committed",
  Released = "released",
}

/** Every status of a reservation. */
export const RESERVATION_STATUSES: ReservationStatus[] = [
  ReservationStatus.Open,
  ReservationStatus.Committed,
  ReservationStatus.Released,
];

/**
 * The most units one movement adds or takes away: the largest quantity
 * receive, reserve and restock take for a variant, and the largest change,
 * up or down, of an adjustment.
 */
export const MOST_UNITS = 1_000_000;

/** One change to the stock of a variant. quantity is signed: minus takes units away. */
export interface Movement {
  id: string;
  variantId: string;
  kind: MovementKind;
  quantity: number;

  /** The id of the order or other record the movement belongs to, or null. */
  reference: string | null;
  note: string | null;

  /** The id of the app's user who made the movement, or null. */
  userId: string | null;
  occurredAt: Date;
}

/** Units of one variant held for a reference, such as an order that is not paid yet. */
export interface Reservation {
  id: string;
  reference: string;
  variantId: string;
  quantity: number;
  reservedAt: Date;
  expiresAt: Date;
  status: ReservationStatus;

  /** When it became a sale or let its units go. Null while it is open. */
  endedAt: Date | null;
}

/** A quantity of one variant, as reserve() and restock() take it. */
export interface StockLine {
  variantId: string;
  quantity: number;
}

/**
 * The stock of one variant. onHand is what is in the building. reserved is
 * the part of it held for orders that are not paid yet. available is what
 * can still be sold: onHand less reserved. low is true when available is at
 * or under lowStockAt.
 */
export interface StockLevel {
  variantId: string;
  onHand: number;
  available: number;
  reserved: number;
  lowStockAt: number;
  low: boolean;
}

/**
 * Which variants a page of stock is narrowed to. variantIds keeps only
 * those variants, and left out keeps every variant. listed names variants
 * the page has even when they have no movement, with zero units: without
 * it a variant is on the page once it has a movement. lowOnly keeps the
 * variants whose available units are at or under lowStockAt.
 */
export interface StockFilter {
  variantIds?: string[];
  listed?: string[];
  lowOnly?: boolean;
}

/**
 * One page of stock levels. total is the count of variants the filter
 * keeps, on every page together. page is the page that was read, counted
 * from 1: a page past the last one is read as the last one.
 */
export interface StockPage {
  levels: StockLevel[];
  total: number;
  page: number;
  pageSize: number;
}

/** Some movements of a variant, newest first. more is whether older ones are left. */
export interface MovementPage {
  movements: Movement[];
  more: boolean;
}

/** What the app's describeVariants hook says about a variant. */
export interface VariantDescription {
  variantId: string;
  title: string;
  sku: string;
  photoUrl: string | null;
}

/** A note and an instant for a movement. at is left out for now. */
export interface MovementOptions {
  note?: string;
  at?: Date;
}

/** When a hold starts and when it expires. */
export interface ReserveOptions {
  /** Left out, the hold expires reservationMinutes after it starts. */
  expiresAt?: Date;
  at?: Date;
}

/** The instant a release or a commit happened. Left out for now. */
export interface AtOptions {
  at?: Date;
}

/**
 * Thrown when a line cannot be held, or an adjustment would take a variant
 * below zero. It names the variant and how many units are available.
 */
export class OutOfStockError extends AppError {
  readonly safe = true;
  readonly statusCode = 409;

  constructor(
    message: string,
    readonly variantId: string,
    readonly available: number,
  ) {
    super(message);
    this.name = "OutOfStockError";
  }
}

/** "Received", "Sold" and so on: the name of a kind of movement as a page shows it. */
export function kindName(kind: MovementKind): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

/**
 * The link to one page of the inventory page, with the search words and
 * the low stock filter: a query string, which the browser resolves against
 * the address the page is at. A part at its default is left out, so the
 * first page with no filter is "?", the page's own address with no query.
 */
export function inventoryQuery(query: string, lowOnly: boolean, page: number): string {
  const parts: string[] = [];

  if (query !== "") {
    parts.push(`q=${encodeURIComponent(query)}`);
  }

  if (lowOnly) {
    parts.push("low=1");
  }

  if (page > 1) {
    parts.push(`page=${page}`);
  }

  return `?${parts.join("&")}`;
}

/**
 * What a movement did to the units on hand: the quantity of a movement that
 * received, adjusted, sold or returned units, and null for a movement that
 * only held units for an order or let them go.
 */
export function onHandChange(movement: Pick<Movement, "kind" | "quantity">): number | null {
  if (movement.kind === MovementKind.Reserved || movement.kind === MovementKind.Released) {
    return null;
  }

  return movement.quantity;
}

/**
 * What a movement did to the units reserved for orders: plus the units a
 * reservation holds, minus the units a release lets go, and null for every
 * other movement. A reservation's quantity is stored with a minus sign,
 * because it takes units from what is available.
 */
export function reservedChange(movement: Pick<Movement, "kind" | "quantity">): number | null {
  if (movement.kind !== MovementKind.Reserved && movement.kind !== MovementKind.Released) {
    return null;
  }

  return movement.quantity === 0 ? 0 : -movement.quantity;
}

/** A movement's quantity with its sign written out: "+12" or "-3". */
export function signedQuantity(quantity: number): string {
  if (quantity > 0) {
    return `+${quantity}`;
  }

  return String(quantity);
}
