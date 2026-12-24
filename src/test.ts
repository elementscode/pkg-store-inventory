import { ValidationError, db, session, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { MOST_UNITS, MovementKind, OutOfStockError, ReservationStatus } from "./models";
import { adjustStock } from "./rpc";
import {
  adjust,
  available,
  commit,
  movementsOf,
  onHand,
  receive,
  release,
  releaseExpired,
  reservationsOf,
  reserve,
  restock,
  stockLevels,
  stockPage,
} from "./services";

/* A variant or an order nothing else uses. */
function newId(): string {
  return crypto.randomUUID();
}

/* A variant with units received. */
function stocked(units: number): string {
  const variantId = newId();

  receive(variantId, units);

  return variantId;
}

function levelOf(variantId: string) {
  return stockLevels([variantId])[0];
}

function kindsOf(variantId: string): MovementKind[] {
  return movementsOf(variantId).map((movement) => movement.kind).sort();
}

test("store inventory", () => {
  test("a variant with no movements has 0 available and 0 on hand", () => {
    configure();

    const variantId = newId();

    equal(available([variantId]), { [variantId]: 0 });
    equal(onHand([variantId]), { [variantId]: 0 });
    equal(stockLevels([variantId]), []);
  });

  test("receive adds to on hand and available, with its note and the current user", () => {
    const userId = newId();

    configure({}, { currentUserId: () => userId });

    const variantId = newId();
    const at = new Date("2026-03-01T12:00:00Z");

    receive(variantId, 12, { note: "  First delivery  ", at });

    equal(available([variantId])[variantId], 12);
    equal(onHand([variantId])[variantId], 12);

    const movement = movementsOf(variantId)[0];

    equal(movement.kind, MovementKind.Received);
    equal(movement.quantity, 12);
    equal(movement.note, "First delivery");
    equal(movement.userId, userId);
    equal(movement.reference, null);
    equal(movement.occurredAt.toISOString(), at.toISOString());
  });

  test("receive refuses a quantity that is not a whole number above zero", () => {
    configure();

    const variantId = newId();

    assert(throws(() => receive(variantId, 0)) instanceof ValidationError);
    assert(throws(() => receive(variantId, -2)) instanceof ValidationError);
    assert(throws(() => receive(variantId, 1.5)) instanceof ValidationError);
    equal(movementsOf(variantId), []);
  });

  test("adjust moves the stock up and down and stores no note as null", () => {
    configure();

    const variantId = stocked(10);

    adjust(variantId, -3, { note: "Damaged in the warehouse" });
    adjust(variantId, 1);

    equal(available([variantId])[variantId], 8);
    equal(onHand([variantId])[variantId], 8);
    equal(movementsOf(variantId)[0].note, null);
  });

  test("a movement of more than a million units is refused, and stock above the range of a 32-bit integer is still read", () => {
    session.login(newId());
    configure({}, { authorize: () => true });

    const variantId = stocked(5);
    const refused = throws(() => adjustStock(variantId, 2147483647, ""));

    assert(refused instanceof ValidationError, `adjustStock threw ${refused}`);
    assert(throws(() => adjustStock(variantId, MOST_UNITS + 1, "")) instanceof ValidationError);
    assert(throws(() => adjust(variantId, -(MOST_UNITS + 1))) instanceof ValidationError);
    assert(throws(() => receive(variantId, MOST_UNITS + 1)) instanceof ValidationError);
    assert(throws(() => restock(newId(), [{ variantId, quantity: MOST_UNITS + 1 }])) instanceof ValidationError);

    const twice = [{ variantId, quantity: MOST_UNITS }, { variantId, quantity: 1 }];

    assert(throws(() => reserve(newId(), twice)) instanceof ValidationError);
    equal(available([variantId])[variantId], 5);
    equal(movementsOf(variantId).length, 1);

    // The largest adjustment is taken, and 2,200 receipts of a million
    // units each sum to more than a 32-bit integer holds.
    equal(adjustStock(variantId, MOST_UNITS, "").available, MOST_UNITS + 5);

    db.query`
      insert into storeInventory.movements (
        variantId,
        kind,
        quantity,
        occurredAt
      )
      select
        ${variantId}::uuid,
        'received',
        ${MOST_UNITS}::integer,
        now()
      from generate_series(1, 2200)
    `;

    const units = 2201 * MOST_UNITS + 5;

    equal(available([variantId])[variantId], units);
    equal(onHand([variantId])[variantId], units);
    equal(stockLevels([variantId])[0].available, units);
    equal(stockPage({ variantIds: [variantId] }, 1, 25).levels[0].onHand, units);
    equal(adjustStock(variantId, -5, "").available, units - 5);
  });

  test("adjust refuses a change that would take available below zero", () => {
    configure();

    const variantId = stocked(5);

    reserve(newId(), [{ variantId, quantity: 4 }]);

    const err = throws(() => adjust(variantId, -2));

    assert(err instanceof OutOfStockError, `threw ${err}`);
    equal((err as OutOfStockError).variantId, variantId);
    equal((err as OutOfStockError).available, 1);
    equal(available([variantId])[variantId], 1);
    assert(throws(() => adjust(variantId, 0)) instanceof ValidationError);

    adjust(variantId, -1);

    equal(available([variantId])[variantId], 0);
  });

  test("reserve holds stock: available goes down and on hand stays", () => {
    configure();

    const variantId = stocked(5);
    const order = newId();
    const at = new Date("2026-04-02T09:00:00Z");

    reserve(order, [{ variantId, quantity: 2 }], { at });

    equal(available([variantId])[variantId], 3);
    equal(onHand([variantId])[variantId], 5);

    const held = reservationsOf(order);

    equal(held.length, 1);
    equal(held[0].status, ReservationStatus.Open);
    equal(held[0].quantity, 2);
    equal(held[0].endedAt, null);
    equal(held[0].expiresAt.toISOString(), "2026-04-02T09:30:00.000Z");
  });

  test("reserve uses the reservationMinutes option and an expiresAt it is given", () => {
    configure({ reservationMinutes: 10 });

    const variantId = stocked(5);
    const first = newId();
    const second = newId();
    const at = new Date("2026-04-02T09:00:00Z");

    reserve(first, [{ variantId, quantity: 1 }], { at });
    reserve(second, [{ variantId, quantity: 1 }], { at, expiresAt: new Date("2026-04-03T00:00:00Z") });

    equal(reservationsOf(first)[0].expiresAt.toISOString(), "2026-04-02T09:10:00.000Z");
    equal(reservationsOf(second)[0].expiresAt.toISOString(), "2026-04-03T00:00:00.000Z");
  });

  test("reserve holds every line or none, and names the variant that ran out", () => {
    configure({}, {
      describeVariants: (variantIds) => {
        return variantIds.map((variantId) => ({
          variantId,
          title: "Stoneware Mug / Moss",
          sku: "MUG-MOSS",
          photoUrl: null,
        }));
      },
    });

    const plenty = stocked(10);
    const scarce = stocked(1);
    const order = newId();

    const err = throws(() => {
      reserve(order, [
        { variantId: plenty, quantity: 2 },
        { variantId: scarce, quantity: 2 },
      ]);
    });

    assert(err instanceof OutOfStockError, `threw ${err}`);
    equal((err as OutOfStockError).variantId, scarce);
    equal((err as OutOfStockError).available, 1);
    equal(err.message, "Only 1 of Stoneware Mug / Moss are available.");
    equal(available([plenty, scarce]), { [plenty]: 10, [scarce]: 1 });
    equal(reservationsOf(order), []);
  });

  test("a variant with nothing available is sold out", () => {
    configure();

    const variantId = newId();
    const err = throws(() => reserve(newId(), [{ variantId, quantity: 1 }]));

    assert(err instanceof OutOfStockError, `threw ${err}`);
    equal((err as OutOfStockError).available, 0);
    equal(err.message, `${variantId} is sold out.`);
  });

  test("reserve adds up two lines of one variant and refuses a bad quantity", () => {
    configure();

    const variantId = stocked(3);
    const order = newId();

    reserve(order, [
      { variantId, quantity: 1 },
      { variantId, quantity: 2 },
    ]);

    equal(available([variantId])[variantId], 0);
    equal(reservationsOf(order).map((each) => each.quantity), [3]);
    assert(throws(() => reserve(newId(), [{ variantId, quantity: 0 }])) instanceof ValidationError);
  });

  test("release lets go of the open reservations of a reference", () => {
    configure();

    const variantId = stocked(5);
    const order = newId();

    reserve(order, [{ variantId, quantity: 2 }]);

    equal(release(order), 2);
    equal(available([variantId])[variantId], 5);
    equal(onHand([variantId])[variantId], 5);
    equal(reservationsOf(order)[0].status, ReservationStatus.Released);
    assert(reservationsOf(order)[0].endedAt !== null);
    equal(release(order), 0);
    equal(available([variantId])[variantId], 5);
  });

  test("commit turns the open reservations of a reference into sold", () => {
    configure();

    const variantId = stocked(5);
    const order = newId();
    const at = new Date("2026-05-05T10:00:00Z");

    reserve(order, [{ variantId, quantity: 2 }], { at });

    equal(commit(order, { at }), 2);
    equal(available([variantId])[variantId], 3);
    equal(onHand([variantId])[variantId], 3);
    equal(reservationsOf(order)[0].status, ReservationStatus.Committed);
    equal(reservationsOf(order)[0].endedAt?.toISOString(), at.toISOString());

    equal(kindsOf(variantId), [
      MovementKind.Received,
      MovementKind.Released,
      MovementKind.Reserved,
      MovementKind.Sold,
    ]);

    equal(commit(order), 0);
    equal(onHand([variantId])[variantId], 3);
  });

  test("restock writes a returned movement per variant", () => {
    configure();

    const variantId = stocked(5);
    const order = newId();

    reserve(order, [{ variantId, quantity: 2 }]);
    commit(order);
    restock(order, [{ variantId, quantity: 1 }], { note: "Refund" });

    equal(available([variantId])[variantId], 4);
    equal(onHand([variantId])[variantId], 4);

    const returned = movementsOf(variantId).find((each) => each.kind === MovementKind.Returned);

    equal(returned?.quantity, 1);
    equal(returned?.reference, order);
    equal(returned?.note, "Refund");
  });

  test("reserve first lets go of the expired holds on the variants it touches", () => {
    configure();

    const variantId = stocked(1);
    const abandoned = newId();
    const order = newId();

    reserve(abandoned, [{ variantId, quantity: 1 }], { at: new Date("2026-06-01T10:00:00Z") });

    const early = throws(() => {
      reserve(order, [{ variantId, quantity: 1 }], { at: new Date("2026-06-01T10:29:00Z") });
    });

    assert(early instanceof OutOfStockError, `threw ${early}`);

    reserve(order, [{ variantId, quantity: 1 }], { at: new Date("2026-06-01T10:30:00Z") });

    equal(reservationsOf(abandoned)[0].status, ReservationStatus.Released);
    equal(reservationsOf(order)[0].status, ReservationStatus.Open);
    equal(available([variantId])[variantId], 0);
    equal(commit(abandoned), 0);
  });

  test("releaseExpired lets go of every hold whose time is up", () => {
    configure();

    const stale = stocked(4);
    const current = stocked(4);
    const old = newId();
    const fresh = newId();
    const at = new Date();

    reserve(old, [{ variantId: stale, quantity: 1 }], { at: new Date(at.getTime() - 3_600_000) });
    reserve(fresh, [{ variantId: current, quantity: 1 }], { at });

    assert(releaseExpired(at) >= 1);
    equal(reservationsOf(old)[0].status, ReservationStatus.Released);
    equal(reservationsOf(fresh)[0].status, ReservationStatus.Open);
    equal(available([stale, current]), { [stale]: 4, [current]: 3 });
    equal(releaseExpired(at), 0);
  });

  test("stockLevels has on hand, reserved, available and the low mark of each variant", () => {
    configure({ lowStockAt: 3 });

    const full = stocked(10);
    const low = stocked(5);

    reserve(newId(), [{ variantId: low, quantity: 2 }]);

    equal(levelOf(full), {
      variantId: full,
      onHand: 10,
      available: 10,
      reserved: 0,
      lowStockAt: 3,
      low: false,
    });

    equal(levelOf(low), {
      variantId: low,
      onHand: 5,
      available: 3,
      reserved: 2,
      lowStockAt: 3,
      low: true,
    });

    const all = stockLevels().map((level) => level.variantId);

    assert(all.includes(full) && all.includes(low));
  });

  test("movementsOf is newest first and stops at its limit", () => {
    configure();

    const variantId = newId();

    receive(variantId, 5, { at: new Date("2026-01-01T00:00:00Z") });
    adjust(variantId, -1, { at: new Date("2026-01-03T00:00:00Z") });
    receive(variantId, 2, { at: new Date("2026-01-02T00:00:00Z") });

    equal(movementsOf(variantId).map((each) => each.quantity), [-1, 2, 5]);
    equal(movementsOf(variantId, 2).map((each) => each.quantity), [-1, 2]);
  });

  test("an async currentUserId hook that rejects stops the write", async () => {
    configure({}, {
      currentUserId: async () => {
        await Promise.resolve();

        throw new Error("no session");
      },
    });

    const variantId = newId();

    equal(throws(() => receive(variantId, 5)).message, "no session");
    equal(throws(() => adjust(variantId, 5)).message, "no session");
    equal(throws(() => restock(newId(), [{ variantId, quantity: 1 }])).message, "no session");

    configure();

    equal(movementsOf(variantId), []);
  });

  test("an async describeVariants hook that rejects inside reserve leaves nothing held", async () => {
    const variantId = stocked(1);
    const order = newId();

    configure({}, {
      describeVariants: async () => {
        await Promise.resolve();

        throw new Error("the catalog is away");
      },
    });

    const err = throws(() => {
      reserve(order, [{ variantId, quantity: 2 }]);
    });

    equal(err.message, "the catalog is away");

    configure();

    equal(reservationsOf(order), []);
    equal(available([variantId])[variantId], 1);
  });
});
