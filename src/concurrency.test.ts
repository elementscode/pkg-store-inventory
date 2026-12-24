/**
 * These tests commit for real, because they run two transactions at once
 * on two connections: inside a test's own transaction there is one
 * connection, and the two calls would run one after the other. Each test
 * uses variants of its own and removes what it wrote.
 *
 * @test tx=false
 */
import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { OutOfStockError, ReservationStatus } from "./models";
import {
  adjust,
  available,
  commit,
  onHand,
  receive,
  release,
  releaseExpired,
  reservationsOf,
  reserve,
} from "./services";

/* What one buyer's attempt came to. */
interface Attempt {
  held: boolean;
  error: unknown;
}

/*
 * One buyer's hold on one unit, as a promise. It is marked async, so the
 * build does not wait for it at the call and two of them run at once.
 */
async function buy(reference: string, variantId: string): Promise<Attempt> {
  try {
    reserve(reference, [{ variantId, quantity: 1 }]);

    return { held: true, error: null };
  } catch (error) {
    return { held: false, error };
  }
}

/* The same for taking one unit out by hand. */
async function takeOne(variantId: string): Promise<Attempt> {
  try {
    adjust(variantId, -1);

    return { held: true, error: null };
  } catch (error) {
    return { held: false, error };
  }
}

/*
 * How many holds a test races at once. Each racing call runs on a connection
 * of its own, and a test worker has 20. The last test starts two calls and
 * three more for each hold, so 6 holds are 20 calls. A call past the 20th
 * would not race: it would wait for a connection, and throw when none came
 * free or Postgres opened no new one within 10 seconds. The test then counts
 * a hold short for each call that threw.
 */
const PAIRS = 6;

/* What one call came to: the number it returned, or the error it threw. */
interface Outcome {
  value: number | null;
  error: unknown;
}

/* One call as a promise that keeps its error, so a call that throws does not
   stop the other calls of the race. */
async function attempt(run: () => Promise<number | void>): Promise<Outcome> {
  try {
    return { value: (await run()) ?? null, error: null };
  } catch (error) {
    return { value: null, error };
  }
}

function cleanUp(variantIds: string[]): void {
  db.query`
    delete from storeInventory.reservations
    where variantId = any(${variantIds}::uuid[])
  `;

  db.query`
    delete from storeInventory.movements
    where variantId = any(${variantIds}::uuid[])
  `;
}

test("store inventory under concurrency", () => {
  test("two buyers cannot both get the last unit", async () => {
    configure();

    const variantId = crypto.randomUUID();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    receive(variantId, 1);

    const attempts = await Promise.all([buy(first, variantId), buy(second, variantId)]);
    const won = attempts.filter((attempt) => attempt.held);
    const lost = attempts.filter((attempt) => !attempt.held);

    equal(won.length, 1);
    equal(lost.length, 1);
    equal(lost[0].error instanceof OutOfStockError, true, String(lost[0].error));
    equal((lost[0].error as OutOfStockError).variantId, variantId);
    equal((lost[0].error as OutOfStockError).available, 0);
    equal(available([variantId])[variantId], 0);
    equal(onHand([variantId])[variantId], 1);
    equal(reservationsOf(first).length + reservationsOf(second).length, 1);

    cleanUp([variantId]);
  });

  test("twenty buyers for three units: three get one and available ends at 0", async () => {
    configure();

    const variantId = crypto.randomUUID();
    const buyers = Array.from({ length: 20 }, () => crypto.randomUUID());

    receive(variantId, 3);

    const attempts = await Promise.all(buyers.map((reference) => buy(reference, variantId)));
    const lost = attempts.filter((attempt) => !attempt.held);

    equal(attempts.length - lost.length, 3);
    equal(lost.every((attempt) => attempt.error instanceof OutOfStockError), true);
    equal(available([variantId])[variantId], 0);

    cleanUp([variantId]);
  });

  test("a buyer and a negative adjustment cannot both take the last unit", async () => {
    configure();

    const variantId = crypto.randomUUID();

    receive(variantId, 1);

    const attempts = await Promise.all([buy(crypto.randomUUID(), variantId), takeOne(variantId)]);

    equal(attempts.filter((attempt) => attempt.held).length, 1);
    equal(available([variantId])[variantId], 0);

    cleanUp([variantId]);
  });

  test("two orders that share two variants in opposite order both finish", async () => {
    configure();

    const mug = crypto.randomUUID();
    const bowl = crypto.randomUUID();

    receive(mug, 5);
    receive(bowl, 5);

    async function order(lines: string[]): Promise<boolean> {
      reserve(crypto.randomUUID(), lines.map((variantId) => ({ variantId, quantity: 1 })));

      return true;
    }

    const done = await Promise.all([order([mug, bowl]), order([bowl, mug])]);

    equal(done, [true, true]);
    equal(available([mug, bowl]), { [mug]: 3, [bowl]: 3 });

    cleanUp([mug, bowl]);
  });

  test("a late payment for an expired hold and a new hold on its variant both finish", async () => {
    configure();

    const hourAgo = new Date(Date.now() - 3_600_000);
    const expired = { at: hourAgo, expiresAt: new Date(hourAgo.getTime() + 60_000) };
    const variantIds = Array.from({ length: PAIRS }, () => crypto.randomUUID());
    const late = variantIds.map(() => crypto.randomUUID());

    for (const [at, variantId] of variantIds.entries()) {
      receive(variantId, 1);
      reserve(late[at], [{ variantId, quantity: 1 }], expired);
    }

    // commit ends the hold's row and then takes the variant's lock for the
    // sale. reserve takes the variant's lock and then ends the expired
    // hold's row. Taken in those two orders, each waits for the other.
    const payments = Promise.all(late.map((reference) => attempt(async () => commit(reference))));
    const holds = await Promise.all(variantIds.map((variantId) => buy(crypto.randomUUID(), variantId)));
    const sold = await payments;

    for (const [at, variantId] of variantIds.entries()) {
      const units = sold[at].value ?? 0;

      equal(sold[at].error, null, String(sold[at].error));
      equal(holds[at].held || holds[at].error instanceof OutOfStockError, true, String(holds[at].error));

      // The one unit went to the payment or to the new hold, never to both.
      equal(units + (holds[at].held ? 1 : 0), 1);
      equal(available([variantId])[variantId], 0);
      equal(onHand([variantId])[variantId], 1 - units);
    }

    cleanUp(variantIds);
  });

  test("the expiry job, a cancel, a payment and a new hold on the same expired holds all finish", async () => {
    configure();

    const hourAgo = new Date(Date.now() - 3_600_000);
    const expired = { at: hourAgo, expiresAt: new Date(hourAgo.getTime() + 60_000) };
    const mug = crypto.randomUUID();
    const bowl = crypto.randomUUID();
    const stale = Array.from({ length: PAIRS }, () => crypto.randomUUID());

    receive(mug, 50);
    receive(bowl, 50);

    for (const [at, reference] of stale.entries()) {
      const lines = [{ variantId: mug, quantity: 1 }, { variantId: bowl, quantity: 1 }];

      reserve(reference, at % 2 === 0 ? lines : [...lines].reverse(), expired);
    }

    // Every call here ends rows of the same expired holds. Ended in an
    // order of each call's own, two calls that each hold a row the other
    // wants wait for each other.
    const racers: Promise<Outcome>[] = [
      attempt(async () => releaseExpired()),
      attempt(async () => releaseExpired()),
    ];

    for (const [at, reference] of stale.entries()) {
      const lines = [{ variantId: bowl, quantity: 1 }, { variantId: mug, quantity: 1 }];

      racers.push(attempt(async () => release(reference)));
      racers.push(attempt(async () => commit(reference)));
      racers.push(attempt(async () => reserve(crypto.randomUUID(), at % 2 === 0 ? lines : [...lines].reverse())));
    }

    const outcomes = await Promise.all(racers);
    const ended = stale.flatMap((reference) => reservationsOf(reference));

    equal(outcomes.filter((outcome) => outcome.error !== null).map((outcome) => String(outcome.error)), []);
    equal(ended.filter((reservation) => reservation.status === ReservationStatus.Open), []);

    // Each stale hold was let go or sold, and each new hold has one unit.
    for (const variantId of [mug, bowl]) {
      const sold = ended.filter((reservation) => {
        return reservation.variantId === variantId && reservation.status === ReservationStatus.Committed;
      });

      equal(onHand([variantId])[variantId], 50 - sold.length);
      equal(available([variantId])[variantId], 50 - sold.length - PAIRS);
    }

    cleanUp([mug, bowl]);
  });
});
