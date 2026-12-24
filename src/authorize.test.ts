import { AuthError, ForbiddenError, Request, Response, session, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import * as rpcs from "./rpc";
import { StoreInventoryAction } from "./models";
import inventoryLoad from "./pages/inventory";
import { adjustStock, variantMovements } from "./rpc";
import { available, movementsOf, receive } from "./services";

/* A request with no params and no query, and a response nothing reads. */
const REQUEST = { params: {}, query: {} } as unknown as Request;

const RESPONSE = {} as unknown as Response;

const ACTIONS = [StoreInventoryAction.Read, StoreInventoryAction.Adjust];

/* Counts the movements of a variant, which is how a test sees that a
   refused call wrote nothing. */
function movementCount(variantId: string): number {
  return movementsOf(variantId, 500).length;
}

/* A variant with ten units, received before the hook under test is set,
   with a user signed in to the test's session. */
function stocked(): string {
  const variantId = crypto.randomUUID();

  session.login(crypto.randomUUID());
  configure();
  receive(variantId, 10);

  return variantId;
}

/* Every function a browser can reach, under the action it passes to the
   authorize hook. */
function guarded(variantId: string): Record<StoreInventoryAction, Record<string, () => unknown>> {
  return {
    [StoreInventoryAction.Read]: {
      "inventory load": () => inventoryLoad(REQUEST, RESPONSE),
      variantMovements: () => variantMovements(variantId),
    },

    [StoreInventoryAction.Adjust]: {
      adjustStock: () => adjustStock(variantId, -1, "Counted"),
    },
  };
}

/* Configures the package with a hook that refuses one action and allows the other. */
function refuse(refused: StoreInventoryAction): void {
  configure({}, {
    authorize: (action) => {
      if (action === refused) {
        throw new ForbiddenError();
      }

      return true;
    },
  });
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of the other. */
function refusesOnly(refused: StoreInventoryAction): void {
  const variantId = stocked();
  const calls = guarded(variantId);

  refuse(refused);

  for (const [name, call] of Object.entries(calls[refused])) {
    const err = throws(call);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
  }

  for (const action of ACTIONS) {
    if (action !== refused) {
      for (const call of Object.values(calls[action])) {
        call();
      }
    }
  }
}

test("authorize", () => {
  test("with nobody signed in and a hook that allows everyone, every load and rpc refuses and writes nothing", () => {
    const variantId = crypto.randomUUID();
    let asked = 0;

    configure();
    receive(variantId, 10);

    configure({}, {
      authorize: () => {
        asked += 1;

        return true;
      },
    });

    const calls = guarded(variantId);
    const named = ACTIONS.flatMap((action) => Object.keys(calls[action]));

    // Every @rpc function of the package is in the table, so a new one
    // cannot be left out of this test.
    for (const name of Object.keys(rpcs)) {
      assert(named.includes(name), `${name} is an rpc this test does not call`);
    }

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof AuthError, `${name} threw ${err}`);
      }
    }

    equal(asked, 0);
    equal(available([variantId])[variantId], 10);
    equal(movementCount(variantId), 1);
  });

  test("a hook that refuses Read refuses the page's load, the history, and an adjustment, which returns the stock", () => {
    const variantId = stocked();

    refuse(StoreInventoryAction.Read);

    assert(throws(() => inventoryLoad(REQUEST, RESPONSE)) instanceof ForbiddenError, "the page's load");
    assert(throws(() => variantMovements(variantId)) instanceof ForbiddenError, "the history");
    assert(throws(() => adjustStock(variantId, -1, "Counted")) instanceof ForbiddenError, "an adjustment");

    configure();

    equal(available([variantId])[variantId], 10);
    equal(movementCount(variantId), 1);
  });

  test("the note of an adjustment is cut to 500 characters", () => {
    const variantId = stocked();

    configure({}, { authorize: () => true });
    adjustStock(variantId, -1, "n".repeat(200000));

    equal(movementsOf(variantId)[0].note?.length, 500);
  });

  test("a hook that refuses Adjust refuses adjustStock, and the page loads without its Adjust buttons", () => {
    refusesOnly(StoreInventoryAction.Adjust);

    equal(inventoryLoad(REQUEST, RESPONSE).canAdjust, false);
  });

  test("with no hook, every function of every action refuses", () => {
    const variantId = stocked();
    const calls = guarded(variantId);

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
        assert(err.message.includes("storeInventory.configure()"), "the message says what to pass");
      }
    }

    equal(available([variantId])[variantId], 10);
  });

  test("a hook that allows lets the adjustment through and returns the new stock", () => {
    const variantId = stocked();

    configure({ lowStockAt: 8 }, { authorize: () => true, currentUserId: () => null });

    const level = adjustStock(variantId, -3, "Damaged");

    equal(level, {
      variantId,
      onHand: 7,
      available: 7,
      reserved: 0,
      lowStockAt: 8,
      low: true,
    });

    equal(
      variantMovements(variantId).movements.map((movement) => movement.note),
      ["Damaged", null],
    );
    equal(inventoryLoad(REQUEST, RESPONSE).canAdjust, true);
  });

  test("a hook that returns nothing is refused, and nothing is written", () => {
    const variantId = stocked();
    const calls = guarded(variantId);

    // A hook written for the old rule: it checks and returns nothing.
    configure({}, { authorize: (() => {}) as unknown as () => boolean });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }

    configure();

    equal(available([variantId])[variantId], 10);
  });

  test("an async hook that returns true is allowed", () => {
    const variantId = stocked();

    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    equal(adjustStock(variantId, -1, "Counted").available, 9);
    equal(variantMovements(variantId).movements.length, 2);
    equal(inventoryLoad(REQUEST, RESPONSE).canAdjust, true);
  });

  test("an async hook that returns false is refused, and nothing is written", () => {
    const variantId = stocked();
    const calls = guarded(variantId);

    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }

    configure();

    equal(available([variantId])[variantId], 10);
  });

  test("an error the hook throws passes through unchanged", () => {
    const variantId = stocked();

    configure({}, {
      authorize: () => {
        throw new AuthError();
      },
    });

    const err = throws(() => variantMovements(variantId));

    assert(err instanceof AuthError, `threw ${err}`);
    assert(!(err instanceof ForbiddenError), "it is not turned into a ForbiddenError");
  });

  test("an async hook that refuses after a wait refuses every function, and nothing is written", async () => {
    const variantId = stocked();
    const calls = guarded(variantId);

    // A hook that reads the user's roles from the database answers late.
    configure({}, {
      authorize: async () => {
        await Promise.resolve();

        throw new ForbiddenError();
      },
    });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }

    configure();

    equal(available([variantId])[variantId], 10);
    equal(movementsOf(variantId).length, 1);
  });
});
