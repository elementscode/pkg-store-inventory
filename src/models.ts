import { AppError } from "@elements/app";

/** What a person can do in the inventory. The app's authorize hook is given one. */
export enum StoreInventoryAction {
  /** Open the inventory page and read the stock and the movement history of a variant. */
  Read,

  /** Change the stock of a variant from the Adjust dialog. */
  Adjust,
}

/**
 * What a movement did to the stock of a variant. The values are the labels
 * of the Postgres type storeInventory.movementKind. Received is stock that
 * arrived. Adjusted is a correction after a count, up or down. Reserved
 * holds units for an order that is not paid yet, and released lets held
 * units go. Sold takes units out for a paid order. Returned puts units back
 * after a refund.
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
 * Where a reservation stands. The values are the labels of the Postgres type
 * storeInventory.reservationStatus. Open still holds its units. Committed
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

/** A movement's quantity with its sign written out: "+12" or "-3". */
export function signedQuantity(quantity: number): string {
  if (quantity > 0) {
    return `+${quantity}`;
  }

  return String(quantity);
}
