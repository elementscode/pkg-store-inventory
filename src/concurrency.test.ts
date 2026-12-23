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
import { OutOfStockError } from "./models";
import { adjust, available, onHand, receive, reservationsOf, reserve } from "./services";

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
});
