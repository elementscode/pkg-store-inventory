import { ValidationError, db } from "@elements/app";
import { actingUserId, describeVariants, storeInventoryOptions } from "./configure";
import {
  AtOptions,
  MOST_UNITS,
  Movement,
  MovementKind,
  MovementOptions,
  OutOfStockError,
  Reservation,
  ReserveOptions,
  StockFilter,
  StockLevel,
  StockLine,
  StockPage,
} from "./models";

interface VariantCount {
  variantId: string;
  units: number;
}

/* A quantity is a whole number of units above zero, and MOST_UNITS at most. */
function checkQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > MOST_UNITS) {
    throw new ValidationError("A quantity must be a whole number above zero.");
  }
}

/* An empty note is no note, and is stored as null. */
function noteOf(opts: MovementOptions): string | null {
  const note = (opts.note ?? "").trim();

  if (note === "") {
    return null;
  }

  return note;
}

/* The lines with one line per variant, quantities added. */
function mergeLines(lines: StockLine[]): StockLine[] {
  const merged = new Map<string, number>();

  for (const line of lines) {
    checkQuantity(line.quantity);
    merged.set(line.variantId, (merged.get(line.variantId) ?? 0) + line.quantity);
  }

  return [...merged].map(([variantId, quantity]) => {
    // Two lines of one variant are one movement, with the same bound.
    checkQuantity(quantity);

    return { variantId, quantity };
  });
}

/* A count per variant as a record, with 0 for a variant that has no row. */
function countsOf(variantIds: string[], rows: VariantCount[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const variantId of variantIds) {
    counts[variantId] = 0;
  }

  for (const row of rows) {
    counts[row.variantId] = row.units;
  }

  return counts;
}

/*
 * Takes the lock of each variant until the transaction ends, in the order
 * of the ids, so two holds that share variants never wait on each other in
 * a circle. The trigger on storeInventory.movements takes the same lock.
 */
function lockVariants(variantIds: string[]): void {
  db.query`
    select pg_advisory_xact_lock(hashtextextended(held.variantId::text, 0))
    from (
      select distinct line.variantId
      from unnest(${variantIds}::uuid[]) as line (variantId)
      order by line.variantId
    ) as held
  `;
}

/* The error for a variant that has fewer units available than were asked for. */
function outOfStock(variantId: string, units: number): OutOfStockError {
  const title = describeVariants([variantId])[0].title;

  if (units <= 0) {
    return new OutOfStockError(`${title} is sold out.`, variantId, 0);
  }

  return new OutOfStockError(`Only ${units} of ${title} are available.`, variantId, units);
}

/**
 * The units of each variant that can still be sold: the sum of all of its
 * movements. A variant with no movements has 0.
 *
 * @server
 */
export function available(variantIds: string[]): Record<string, number> {
  const rows = db.query<VariantCount>`
    select
      variantId,
      sum(quantity)::bigint as units
    from storeInventory.movements
    where variantId = any(${variantIds}::uuid[])
    group by variantId
  `.all();

  return countsOf(variantIds, rows);
}

/**
 * The units of each variant in the building: available plus what is held
 * for orders that are not paid yet. A variant with no movements has 0.
 *
 * @server
 */
export function onHand(variantIds: string[]): Record<string, number> {
  const rows = db.query<VariantCount>`
    select
      variantId,
      sum(quantity)::bigint as units
    from storeInventory.movements
    where
      variantId = any(${variantIds}::uuid[])
      and kind in ('received', 'adjusted', 'sold', 'returned')
    group by variantId
  `.all();

  return countsOf(variantIds, rows);
}

/**
 * Adds stock that arrived.
 *
 * @server
 */
export function receive(variantId: string, quantity: number, opts: MovementOptions = {}): void {
  checkQuantity(quantity);

  db.query`
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      note,
      userId,
      occurredAt
    ) values (
      ${variantId},
      ${MovementKind.Received},
      ${quantity},
      ${noteOf(opts)},
      ${actingUserId()},
      ${opts.at ?? new Date()}
    )
  `;
}

/**
 * Corrects the stock of a variant by a number of units, up or down, and
 * MOST_UNITS at most either way. It throws an OutOfStockError for a change that would take the available
 * units below zero, and the database refuses the same write.
 *
 * @server
 */
export function adjust(variantId: string, delta: number, opts: MovementOptions = {}): void {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MOST_UNITS) {
    throw new ValidationError("An adjustment is a whole number of units, above or below zero.");
  }

  const userId = actingUserId();

  db.tx(() => {
    if (delta < 0) {
      lockVariants([variantId]);

      const units = available([variantId])[variantId];

      if (units + delta < 0) {
        throw outOfStock(variantId, units);
      }
    }

    db.query`
      insert into storeInventory.movements (
        variantId,
        kind,
        quantity,
        note,
        userId,
        occurredAt
      ) values (
        ${variantId},
        ${MovementKind.Adjusted},
        ${delta},
        ${noteOf(opts)},
        ${userId},
        ${opts.at ?? new Date()}
      )
    `;
  });
}

/*
 * Lets go of the open reservations of some variants whose time is up, and
 * writes a released movement for each. It only adds to what is available,
 * so it needs no lock of a variant.
 *
 * Every statement in this file that ends reservations first locks their
 * rows in the order of their ids. Two calls that end the same rows, such as
 * the expiry job and a cancel, then never each hold a row the other waits
 * for.
 */
function releaseExpiredOf(variantIds: string[], at: Date): void {
  db.query`
    with due as (
      select id
      from storeInventory.reservations
      where
        status = 'open'
        and expiresAt <= ${at}::timestamptz
        and variantId = any(${variantIds}::uuid[])
      order by id
      for update
    ),
    ended as (
      update storeInventory.reservations as held
      set
        status = 'released',
        endedAt = ${at}::timestamptz
      from due
      where held.id = due.id
      returning
        held.variantId,
        held.quantity,
        held.reference
    )
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      reference,
      occurredAt
    )
    select
      ended.variantId,
      'released',
      ended.quantity,
      ended.reference,
      ${at}::timestamptz
    from ended
  `;
}

/**
 * Holds stock for a reference, such as an order that is not paid yet: every
 * line or none. It first lets go of the expired holds on the variants it
 * touches. It throws an OutOfStockError, which names the variant and what
 * is available, when a line cannot be held. Two calls for the same variant
 * run one after the other, so two buyers cannot both hold the last unit.
 *
 * @server
 */
export function reserve(reference: string, lines: StockLine[], opts: ReserveOptions = {}): void {
  const held = mergeLines(lines);

  if (held.length === 0) {
    return;
  }

  const at = opts.at ?? new Date();
  const minutes = storeInventoryOptions().reservationMinutes;
  const expiresAt = opts.expiresAt ?? new Date(at.getTime() + minutes * 60_000);
  const variantIds = held.map((line) => line.variantId);
  const quantities = held.map((line) => line.quantity);

  db.tx(() => {
    lockVariants(variantIds);
    releaseExpiredOf(variantIds, at);

    const units = available(variantIds);

    for (const line of held) {
      if (units[line.variantId] < line.quantity) {
        throw outOfStock(line.variantId, units[line.variantId]);
      }
    }

    db.query`
      with held as (
        insert into storeInventory.reservations (
          reference,
          variantId,
          quantity,
          reservedAt,
          expiresAt
        )
        select
          ${reference}::uuid,
          line.variantId,
          line.quantity,
          ${at}::timestamptz,
          ${expiresAt}::timestamptz
        from unnest(${variantIds}::uuid[], ${quantities}::int[]) as line (variantId, quantity)
        returning
          variantId,
          quantity
      )
      insert into storeInventory.movements (
        variantId,
        kind,
        quantity,
        reference,
        occurredAt
      )
      select
        held.variantId,
        'reserved',
        -held.quantity,
        ${reference}::uuid,
        ${at}::timestamptz
      from held
      order by held.variantId
    `;
  });
}

/**
 * Lets go of the open reservations of a reference, for an order that was
 * canceled. Returns the number of units let go, 0 when nothing was held.
 *
 * @server
 */
export function release(reference: string, opts: AtOptions = {}): number {
  const at = opts.at ?? new Date();

  const rows = db.query<{ quantity: number }>`
    with due as (
      select id
      from storeInventory.reservations
      where
        reference = ${reference}::uuid
        and status = 'open'
      order by id
      for update
    ),
    ended as (
      update storeInventory.reservations as held
      set
        status = 'released',
        endedAt = ${at}::timestamptz
      from due
      where held.id = due.id
      returning
        held.variantId,
        held.quantity
    )
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      reference,
      occurredAt
    )
    select
      ended.variantId,
      'released',
      ended.quantity,
      ${reference}::uuid,
      ${at}::timestamptz
    from ended
    returning quantity
  `.all();

  return rows.reduce((sum, row) => sum + row.quantity, 0);
}

/**
 * Turns the open reservations of a reference into sales, for an order that
 * was paid: each writes a released movement and a sold movement, so what is
 * available stays the same and what is on hand goes down. Returns the
 * number of units sold. It is 0 when the reference holds nothing, which is
 * the case after its hold expired and was let go.
 *
 * @server
 */
export function commit(reference: string, opts: AtOptions = {}): number {
  const at = opts.at ?? new Date();

  const rows = db.tx((): { quantity: number }[] => {
    const held = db.query<{ variantId: string }>`
      select variantId
      from storeInventory.reservations
      where
        reference = ${reference}::uuid
        and status = 'open'
    `.all();

    if (held.length === 0) {
      return [];
    }

    // A sold movement takes the lock of its variant. reserve takes that
    // lock before it ends the expired holds of the variant, so the lock is
    // taken here before the holds are ended too. In the other order, a
    // payment for an expired hold and a new hold on its variant would each
    // wait for the other.
    lockVariants(held.map((row) => row.variantId));

    return db.query<{ quantity: number }>`
      with due as (
        select id
        from storeInventory.reservations
        where
          reference = ${reference}::uuid
          and status = 'open'
        order by id
        for update
      ),
      ended as (
        update storeInventory.reservations as held
        set
          status = 'committed',
          endedAt = ${at}::timestamptz
        from due
        where held.id = due.id
        returning
          held.variantId,
          held.quantity
      )
      insert into storeInventory.movements (
        variantId,
        kind,
        quantity,
        reference,
        occurredAt
      )
      select
        ended.variantId,
        step.kind,
        ended.quantity * step.sign,
        ${reference}::uuid,
        ${at}::timestamptz
      from ended
      cross join (
        values
          ('released', 1),
          ('sold', -1)
      ) as step (kind, sign)
      order by
        ended.variantId,
        step.sign desc
      returning quantity
    `.all();
  });

  return rows.reduce((sum, row) => sum + Math.max(row.quantity, 0), 0);
}

/**
 * Puts units back in stock after a refund: one returned movement per line.
 *
 * @server
 */
export function restock(reference: string, lines: StockLine[], opts: MovementOptions = {}): void {
  const returned = mergeLines(lines);

  if (returned.length === 0) {
    return;
  }

  const variantIds = returned.map((line) => line.variantId);
  const quantities = returned.map((line) => line.quantity);

  db.query`
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      reference,
      note,
      userId,
      occurredAt
    )
    select
      line.variantId,
      'returned',
      line.quantity,
      ${reference}::uuid,
      ${noteOf(opts)}::text,
      ${actingUserId()}::uuid,
      ${opts.at ?? new Date()}::timestamptz
    from unnest(${variantIds}::uuid[], ${quantities}::int[]) as line (variantId, quantity)
  `;
}

/**
 * Lets go of every open reservation whose time is up, for a job the app
 * runs on a schedule. Returns the number of reservations let go.
 *
 * @server
 */
export function releaseExpired(now: Date = new Date()): number {
  const rows = db.query<{ id: string }>`
    with due as (
      select id
      from storeInventory.reservations
      where
        status = 'open'
        and expiresAt <= ${now}::timestamptz
      order by id
      for update
    ),
    ended as (
      update storeInventory.reservations as held
      set
        status = 'released',
        endedAt = ${now}::timestamptz
      from due
      where held.id = due.id
      returning
        held.variantId,
        held.quantity,
        held.reference
    )
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      reference,
      occurredAt
    )
    select
      ended.variantId,
      'released',
      ended.quantity,
      ended.reference,
      ${now}::timestamptz
    from ended
    returning id
  `.all();

  return rows.length;
}

/**
 * The stock of every variant that has a movement, or with ids, of those
 * variants that have one. lowStockAt is the `lowStockAt` option.
 *
 * @server
 */
export function stockLevels(variantIds?: string[]): StockLevel[] {
  const lowStockAt = storeInventoryOptions().lowStockAt;

  const rows = db.query<{ variantId: string; onHand: number; available: number }>`
    select
      variantId,
      coalesce(
        sum(quantity) filter (where kind in ('received', 'adjusted', 'sold', 'returned')),
        0
      )::bigint as onHand,
      sum(quantity)::bigint as available
    from storeInventory.movements
    where
      ${variantIds === undefined}::boolean
      or variantId = any(${variantIds ?? []}::uuid[])
    group by variantId
    order by variantId
  `.all();

  return rows.map((row) => ({
    variantId: row.variantId,
    onHand: row.onHand,
    available: row.available,
    reserved: row.onHand - row.available,
    lowStockAt,
    low: row.available <= lowStockAt,
  }));
}

/**
 * One page of stock levels, for a list that grows with the catalog. It
 * reads pageSize variants and counts the ones the filter keeps. A variant
 * has a level once it has a movement, and each variant of filter.listed
 * has one from the start, of zero units. The
 * variants with the fewest units available come first, and variants with
 * the same count are in the order of their ids, so no two pages share a
 * row.
 *
 * @server
 */
export function stockPage(filter: StockFilter, page: number, pageSize: number): StockPage {
  const lowStockAt = storeInventoryOptions().lowStockAt;
  const everyVariant = filter.variantIds === undefined;
  const variantIds = filter.variantIds ?? [];
  const listed = filter.listed ?? [];
  const everyLevel = filter.lowOnly !== true;

  const counted = db.query<{ total: number }>`
    select count(*)::int as total
    from (
      select
        variant.variantId,
        coalesce(sum(movement.quantity), 0) as available
      from (
        select variantId
        from storeInventory.movements
        where
          ${everyVariant}::boolean
          or variantId = any(${variantIds}::uuid[])
        union
        select named.variantId
        from unnest(${listed}::uuid[]) as named (variantId)
        where
          ${everyVariant}::boolean
          or named.variantId = any(${variantIds}::uuid[])
      ) as variant
      left join storeInventory.movements movement on movement.variantId = variant.variantId
      group by variant.variantId
    ) as level
    where
      ${everyLevel}::boolean
      or level.available <= ${lowStockAt}::int
  `.all();

  const total = counted[0].total;
  const last = Math.max(1, Math.ceil(total / pageSize));
  const read = Math.min(Math.max(1, Math.floor(page) || 1), last);

  const rows = db.query<{ variantId: string; onHand: number; available: number }>`
    select
      level.variantId,
      level.onHand,
      level.available
    from (
      select
        variant.variantId,
        coalesce(
          sum(movement.quantity)
            filter (where movement.kind in ('received', 'adjusted', 'sold', 'returned')),
          0
        )::bigint as onHand,
        coalesce(sum(movement.quantity), 0)::bigint as available
      from (
        select variantId
        from storeInventory.movements
        where
          ${everyVariant}::boolean
          or variantId = any(${variantIds}::uuid[])
        union
        select named.variantId
        from unnest(${listed}::uuid[]) as named (variantId)
        where
          ${everyVariant}::boolean
          or named.variantId = any(${variantIds}::uuid[])
      ) as variant
      left join storeInventory.movements movement on movement.variantId = variant.variantId
      group by variant.variantId
    ) as level
    where
      ${everyLevel}::boolean
      or level.available <= ${lowStockAt}::int
    order by
      level.available,
      level.variantId
    limit ${pageSize}
    offset ${(read - 1) * pageSize}
  `.all();

  const levels = rows.map((row) => ({
    variantId: row.variantId,
    onHand: row.onHand,
    available: row.available,
    reserved: row.onHand - row.available,
    lowStockAt,
    low: row.available <= lowStockAt,
  }));

  return { levels, total, page: read, pageSize };
}

/**
 * The movements of a variant, newest first: limit of them, after skipping
 * offset. Movements at the same instant are in the order of their ids.
 *
 * @server
 */
export function movementsOf(
  variantId: string,
  limit: number = 50,
  offset: number = 0,
): Movement[] {
  return db.query<Movement>`
    select
      id,
      variantId,
      kind,
      quantity,
      reference,
      note,
      userId,
      occurredAt
    from storeInventory.movements
    where variantId = ${variantId}
    order by
      occurredAt desc,
      id desc
    limit ${limit}
    offset ${offset}
  `.all();
}

/**
 * The reservations of a reference, in the order they were made.
 *
 * @server
 */
export function reservationsOf(reference: string): Reservation[] {
  return db.query<Reservation>`
    select
      id,
      reference,
      variantId,
      quantity,
      reservedAt,
      expiresAt,
      status,
      endedAt
    from storeInventory.reservations
    where reference = ${reference}
    order by
      reservedAt,
      id
  `.all();
}
