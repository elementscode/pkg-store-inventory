import { AuthError, ForbiddenError, Request, Response, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { StoreInventoryAction } from "./models";
import inventoryLoad from "./pages/inventory";
import { adjustStock, variantMovements } from "./rpc";
import { available, movementsOf, receive } from "./services";

/* A request with no params and no query, and a response nothing reads. */
const REQUEST = { params: {}, query: {} } as unknown as Request;

const RESPONSE = {} as unknown as Response;

const ACTIONS = [StoreInventoryAction.Read, StoreInventoryAction.Adjust];

/* A variant with ten units, received before the hook under test is set. */
function stocked(): string {
  const variantId = crypto.randomUUID();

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
        throw new ForbiddenError(`refused ${StoreInventoryAction[action]}`);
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
    equal(err.message, `refused ${StoreInventoryAction[refused]}`);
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
  test("a hook that refuses Read refuses the page's load and the history, and not an adjustment", () => {
    refusesOnly(StoreInventoryAction.Read);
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

    equal(variantMovements(variantId).map((movement) => movement.note), ["Damaged", null]);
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
    equal(variantMovements(variantId).length, 2);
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
        throw new AuthError("sign in first");
      },
    });

    const err = throws(() => variantMovements(variantId));

    assert(err instanceof AuthError, `threw ${err}`);
    equal(err.message, "sign in first");
  });

  test("an async hook that refuses after a wait refuses every function, and nothing is written", async () => {
    const variantId = stocked();
    const calls = guarded(variantId);

    // A hook that reads the user's roles from the database answers late.
    configure({}, {
      authorize: async (action) => {
        await Promise.resolve();

        throw new ForbiddenError(`refused ${StoreInventoryAction[action]} after a wait`);
      },
    });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(calls[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
        equal(err.message, `refused ${StoreInventoryAction[action]} after a wait`);
      }
    }

    configure();

    equal(available([variantId])[variantId], 10);
    equal(movementsOf(variantId).length, 1);
  });
});
