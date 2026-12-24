import { test, equal, throws, db } from "@elements/app";
import { MOVEMENT_KINDS, MovementKind, RESERVATION_STATUSES, ReservationStatus } from "./models";

function newId(): string {
  return crypto.randomUUID();
}

/* Writes a movement straight to the table, past the package's functions. */
function writeMovement(
  variantId: string,
  kind: MovementKind,
  quantity: number,
  reference: string | null = null,
  note: string | null = null,
): string {
  return db.query<{ id: string }>`
    insert into storeInventory.movements (
      variantId,
      kind,
      quantity,
      reference,
      note
    ) values (
      ${variantId},
      ${kind},
      ${quantity},
      ${reference},
      ${note}
    )
    returning id
  `.firstOrThrow().id;
}

/* Writes a reservation straight to the table. */
function writeReservation(
  quantity: number,
  status: ReservationStatus,
  endedAt: Date | null,
  expiresAt: Date = new Date(Date.now() + 60_000),
): ReservationStatus {
  return db.query<{ status: ReservationStatus }>`
    insert into storeInventory.reservations (
      reference,
      variantId,
      quantity,
      expiresAt,
      status,
      endedAt
    ) values (
      ${newId()},
      ${newId()},
      ${quantity},
      ${expiresAt},
      ${status},
      ${endedAt}
    )
    returning status
  `.firstOrThrow().status;
}

/* The quantity each kind is written with: the sign its check allows. */
const SIGN: Record<MovementKind, number> = {
  [MovementKind.Received]: 1,
  [MovementKind.Adjusted]: 1,
  [MovementKind.Reserved]: -1,
  [MovementKind.Released]: 1,
  [MovementKind.Sold]: -1,
  [MovementKind.Returned]: 1,
};

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "storeInventory.movements.kind",
    constraint: "movements_kind_check",
    values: Object.values(MovementKind) as string[],
  },
  {
    column: "storeInventory.reservations.status",
    constraint: "reservations_status_check",
    values: Object.values(ReservationStatus) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'storeInventory.movements'::regclass,
        'storeInventory.reservations'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

test("store inventory schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });

  test("every movement kind is stored and read back as its label", () => {
    for (const kind of MOVEMENT_KINDS) {
      const variantId = newId();

      writeMovement(variantId, MovementKind.Received, 5);

      const id = writeMovement(variantId, kind, SIGN[kind], newId());

      const row = db.query<{ kind: MovementKind }>`
        select kind
        from storeInventory.movements
        where id = ${id}
      `.firstOrThrow();

      equal(row.kind, kind);
    }
  });

  test("a movement kind outside the list is refused", () => {
    throws(() => writeMovement(newId(), "stolen" as MovementKind, 1));
  });

  test("each kind refuses a quantity with the wrong sign, and zero", () => {
    for (const kind of MOVEMENT_KINDS) {
      const variantId = newId();

      writeMovement(variantId, MovementKind.Received, 5);

      throws(() => writeMovement(variantId, kind, 0, newId()), `${kind} of 0`);

      if (kind !== MovementKind.Adjusted) {
        throws(() => writeMovement(variantId, kind, -SIGN[kind], newId()), `${kind} of ${-SIGN[kind]}`);
      }
    }
  });

  test("a hold, a release, a sale and a return need a reference", () => {
    const variantId = newId();

    writeMovement(variantId, MovementKind.Received, 5);

    throws(() => writeMovement(variantId, MovementKind.Reserved, -1));
    throws(() => writeMovement(variantId, MovementKind.Released, 1));
    throws(() => writeMovement(variantId, MovementKind.Sold, -1));
    throws(() => writeMovement(variantId, MovementKind.Returned, 1));
  });

  test("an empty note is refused: no note is null", () => {
    throws(() => writeMovement(newId(), MovementKind.Received, 1, null, ""));
  });

  test("the database refuses a movement that takes a variant below zero", () => {
    const variantId = newId();

    writeMovement(variantId, MovementKind.Received, 2);
    writeMovement(variantId, MovementKind.Adjusted, -2);

    const err = throws(() => writeMovement(variantId, MovementKind.Adjusted, -1));

    equal(err.message.includes("Stock cannot go below zero"), true, err.message);
    throws(() => writeMovement(newId(), MovementKind.Sold, -1, newId()));
  });

  test("the database refuses deleting stock that is already held", () => {
    const variantId = newId();
    const received = writeMovement(variantId, MovementKind.Received, 2);

    writeMovement(variantId, MovementKind.Reserved, -2, newId());

    throws(() => {
      db.query`
        delete from storeInventory.movements
        where id = ${received}
      `;
    });
  });

  test("a movement is never changed", () => {
    const id = writeMovement(newId(), MovementKind.Received, 2);

    const err = throws(() => {
      db.query`
        update storeInventory.movements
        set quantity = 3
        where id = ${id}
      `;
    });

    equal(err.message.includes("never changed"), true, err.message);
  });

  test("every reservation status is stored and read back as its label", () => {
    for (const status of RESERVATION_STATUSES) {
      const endedAt = status === ReservationStatus.Open ? null : new Date();

      equal(writeReservation(1, status, endedAt), status);
    }
  });

  test("a reservation status outside the list is refused", () => {
    throws(() => writeReservation(1, "lost" as ReservationStatus, new Date()));
  });

  test("a reservation holds at least one unit", () => {
    throws(() => writeReservation(0, ReservationStatus.Open, null));
    throws(() => writeReservation(-1, ReservationStatus.Open, null));
  });

  test("an open reservation has no end, and an ended one has", () => {
    throws(() => writeReservation(1, ReservationStatus.Open, new Date()));
    throws(() => writeReservation(1, ReservationStatus.Committed, null));
    throws(() => writeReservation(1, ReservationStatus.Released, null));
  });

  test("a reservation that ends has a later updatedAt, and a movement has the column", () => {
    const row = db.query<{ id: string; updatedAt: Date }>`
      insert into storeInventory.reservations (
        reference,
        variantId,
        quantity,
        expiresAt,
        updatedAt
      ) values (
        ${newId()},
        ${newId()},
        1,
        now() + interval '1 minute',
        now() - interval '1 hour'
      )
      returning
        id,
        updatedAt
    `.firstOrThrow();

    const ended = db.query<{ updatedAt: Date }>`
      update storeInventory.reservations
      set
        status = 'released',
        endedAt = now()
      where id = ${row.id}
      returning updatedAt
    `.firstOrThrow();

    equal(ended.updatedAt.getTime() > row.updatedAt.getTime(), true);

    const movement = db.query<{ same: boolean }>`
      insert into storeInventory.movements (
        variantId,
        kind,
        quantity
      ) values (
        ${newId()},
        'received',
        1
      )
      returning updatedAt = createdAt as same
    `.firstOrThrow();

    equal(movement.same, true);
  });

  test("a reservation expires after it starts", () => {
    throws(() => writeReservation(1, ReservationStatus.Open, null, new Date(Date.now() - 60_000)));
  });
});
