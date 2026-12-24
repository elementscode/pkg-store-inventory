import { Request, Response, session, test, assert, equal } from "@elements/app";
import { configure } from "./configure";
import { MovementKind, StoreInventoryAction, inventoryQuery, onHandChange, reservedChange } from "./models";
import load from "./pages/inventory";
import { Inventory } from "./pages/inventory/template";
import { variantMovements } from "./rpc";
import { movementsOf, receive, reserve, stockPage } from "./services";

const RESPONSE = {} as unknown as Response;

function request(query: Record<string, string>): Request {
  return { params: {}, query } as unknown as Request;
}

/* The catalog as an app's hooks would answer from it. */
const TITLES: Record<string, { title: string; sku: string; photoUrl: string | null }> = {};

/* The search words the findVariants hook was last given. */
let asked: string[] = [];

function variant(title: string, sku: string, photoUrl: string | null, units: number): string {
  const variantId = crypto.randomUUID();

  TITLES[variantId] = { title, sku, photoUrl };
  receive(variantId, units);

  return variantId;
}

/* A hook that matches every typed word against the title and the SKU. */
async function findVariants(query: string): Promise<string[]> {
  await Promise.resolve();
  asked.push(query);

  const words = query.toLowerCase().split(/\s+/);

  return Object.keys(TITLES).filter((variantId) => {
    const text = `${TITLES[variantId].title} ${TITLES[variantId].sku}`.toLowerCase();

    return words.every((word) => text.includes(word));
  });
}

function setUp(allowAdjust: boolean, search: boolean = true): void {
  asked = [];

  session.login(crypto.randomUUID());

  configure({ lowStockAt: 3 }, {
    authorize: (action) => {
      return allowAdjust || action === StoreInventoryAction.Read;
    },

    describeVariants: async (variantIds) => {
      await Promise.resolve();

      return variantIds
        .filter((variantId) => TITLES[variantId] !== undefined)
        .map((variantId) => ({ variantId, ...TITLES[variantId] }));
    },

    findVariants: search ? findVariants : undefined,
  });
}

/* A word no other test's variant has, so a search finds only this test's. */
function mark(): string {
  return `m${crypto.randomUUID().slice(0, 8)}`;
}

test("inventory page", () => {
  test("load has the variants a search matches, the fewest available first", () => {
    setUp(true);

    const word = mark();
    const pot = variant(`Zinc Pot ${word} / Large`, "POT-L", "/photos/pot?v=1", 9);
    const mug = variant(`Alder Mug ${word} / Moss`, "MUG-MOSS", null, 4);

    reserve(crypto.randomUUID(), [{ variantId: mug, quantity: 2 }]);

    const data = load(request({ q: `  ${word} ` }), RESPONSE);

    equal(data.title, "Inventory");
    equal(data.filter, { query: word, lowOnly: false });
    equal(asked, [word]);
    equal(data.canSearch, true);
    equal(data.canAdjust, true);
    equal(data.total, 2);
    equal(data.page, 1);
    equal(data.pageSize, 25);

    equal(data.rows, [
      {
        variantId: mug,
        onHand: 4,
        available: 2,
        reserved: 2,
        lowStockAt: 3,
        low: true,
        title: `Alder Mug ${word} / Moss`,
        sku: "MUG-MOSS",
        photoUrl: null,
      },
      {
        variantId: pot,
        onHand: 9,
        available: 9,
        reserved: 0,
        lowStockAt: 3,
        low: false,
        title: `Zinc Pot ${word} / Large`,
        sku: "POT-L",
        photoUrl: "/photos/pot?v=1",
      },
    ]);
  });

  test("load with low=1 keeps the low variants of the search, and counts them", () => {
    setUp(true);

    const word = mark();

    variant(`Zinc Pot ${word}`, "POT-L", null, 9);

    const mug = variant(`Alder Mug ${word}`, "MUG-MOSS", null, 3);
    const data = load(request({ q: word, low: "1" }), RESPONSE);

    equal(data.filter, { query: word, lowOnly: true });
    equal(data.total, 1);
    equal(data.rows.map((row) => row.variantId), [mug]);
  });

  test("a search that matches nothing has no rows and a total of 0", () => {
    setUp(true);

    const data = load(request({ q: mark() }), RESPONSE);

    equal(data.total, 0);
    equal(data.rows, []);
    equal(data.page, 1);
  });

  test("load reads the page the query string names", () => {
    setUp(true);

    const word = mark();
    const ids: string[] = [];

    for (let units = 1; units <= 27; units++) {
      ids.push(variant(`Tile ${word} ${units}`, `TILE-${units}`, null, units));
    }

    const first = load(request({ q: word }), RESPONSE);
    const second = load(request({ q: word, page: "2" }), RESPONSE);
    const past = load(request({ q: word, page: "40" }), RESPONSE);

    equal(first.total, 27);
    equal(first.rows.map((row) => row.variantId), ids.slice(0, 25));
    equal(second.page, 2);
    equal(second.rows.map((row) => row.variantId), ids.slice(25));
    equal(past.page, 2, "a page past the last one is the last one");
    equal(past.rows.map((row) => row.variantId), ids.slice(25));
  });

  test("without a findVariants hook the page has no search and ignores q", () => {
    setUp(true, false);

    variant("Zinc Pot", "POT-L", null, 9);

    const all = load(request({}), RESPONSE);
    const searched = load(request({ q: "nothing has this title" }), RESPONSE);

    equal(searched.canSearch, false);
    equal(searched.filter.query, "");
    equal(searched.total, all.total);
  });

  test("a variant the hook does not describe is listed by its id", () => {
    const unknown = crypto.randomUUID();

    session.login(crypto.randomUUID());

    configure({}, {
      authorize: () => true,
      describeVariants: () => [],
      findVariants: () => [unknown],
    });

    receive(unknown, 1);

    const row = load(request({ q: "anything" }), RESPONSE).rows[0];

    equal(row.variantId, unknown);
    equal(row.title, unknown);
    equal(row.sku, "");
    equal(row.photoUrl, null);
  });

  test("a session that may not adjust gets the list with canAdjust false", () => {
    setUp(false);

    const word = mark();
    const pot = variant(`Zinc Pot ${word}`, "POT-L", null, 9);
    const data = load(request({ q: word }), RESPONSE);

    equal(data.canAdjust, false);
    equal(data.rows.map((row) => row.variantId), [pot]);
  });

  test("stockPage reads one page, in an order no two pages share a row of", () => {
    setUp(true);

    const same = [variant("A", "A", null, 4), variant("B", "B", null, 4)].sort();
    const low = variant("C", "C", null, 1);
    const high = variant("D", "D", null, 8);
    const zero = variant("E", "E", null, 2);

    reserve(crypto.randomUUID(), [{ variantId: zero, quantity: 2 }]);

    const variantIds = [...same, low, high, zero];
    const ordered = [zero, low, same[0], same[1], high];
    const first = stockPage({ variantIds }, 1, 2);
    const second = stockPage({ variantIds }, 2, 2);
    const third = stockPage({ variantIds }, 3, 2);
    const past = stockPage({ variantIds }, 9, 2);

    equal(first.total, 5);
    equal(first.pageSize, 2);
    equal(first.levels.map((level) => level.variantId), ordered.slice(0, 2));
    equal(second.levels.map((level) => level.variantId), ordered.slice(2, 4));
    equal(third.levels.map((level) => level.variantId), ordered.slice(4));
    equal(past.page, 3);
    equal(past.levels, third.levels);
    equal(first.levels[0], {
      variantId: zero,
      onHand: 2,
      available: 0,
      reserved: 2,
      lowStockAt: 3,
      low: true,
    });
  });

  test("stockPage with lowOnly keeps the variants at or under lowStockAt", () => {
    setUp(true);

    const at = variant("A", "A", null, 3);
    const over = variant("B", "B", null, 4);
    const page = stockPage({ variantIds: [at, over], lowOnly: true }, 1, 10);

    equal(page.total, 1);
    equal(page.levels.map((level) => level.variantId), [at]);
  });

  test("stockPage with no ids to keep is empty, and with no filter counts every variant", () => {
    setUp(true);

    const before = stockPage({}, 1, 1).total;

    variant("A", "A", null, 3);

    equal(stockPage({}, 1, 1).total, before + 1);
    equal(stockPage({}, 1, 1).levels.length, 1);
    equal(stockPage({ variantIds: [] }, 1, 10), { levels: [], total: 0, page: 1, pageSize: 10 });
  });

  test("the history is read twenty five movements at a time, newest first", () => {
    setUp(true);

    const variantId = crypto.randomUUID();
    const start = Date.now() - 60_000;

    for (let units = 1; units <= 27; units++) {
      receive(variantId, units, { at: new Date(start + units * 1000) });
    }

    const first = variantMovements(variantId);
    const second = variantMovements(variantId, first.movements.length);

    equal(first.more, true);
    equal(first.movements.length, 25);
    equal(first.movements[0].quantity, 27);
    equal(first.movements[24].quantity, 3);
    equal(second.more, false);
    equal(second.movements.map((movement) => movement.quantity), [2, 1]);
  });

  test("movementsOf skips its offset, and movements at one instant are in a fixed order", () => {
    setUp(true);

    const variantId = crypto.randomUUID();
    const at = new Date();

    receive(variantId, 1, { at });
    receive(variantId, 2, { at });
    receive(variantId, 3, { at });

    const all = movementsOf(variantId).map((movement) => movement.id);

    equal(all.length, 3);
    equal(movementsOf(variantId, 2, 0).map((movement) => movement.id), all.slice(0, 2));
    equal(movementsOf(variantId, 2, 2).map((movement) => movement.id), all.slice(2));
  });

  test("a variant with no movement is listed with zero units, and can be searched", () => {
    const word = mark();
    const moved = variant(`Oak Tray ${word}`, "TRAY-1", null, 6);
    const unmoved = crypto.randomUUID();

    TITLES[unmoved] = { title: `Oak Tray ${word} / Wide`, sku: "TRAY-2", photoUrl: null };

    asked = [];

    session.login(crypto.randomUUID());

    configure({ lowStockAt: 3 }, {
      authorize: () => true,
      describeVariants: (variantIds) => variantIds.map((id) => ({ variantId: id, ...TITLES[id] })),
      findVariants,
      listVariants: async () => {
        await Promise.resolve();

        return [moved, unmoved];
      },
    });

    const found = load(request({ q: word }), RESPONSE);

    equal(found.total, 2);
    equal(found.rows.map((row) => row.variantId), [unmoved, moved]);
    equal(found.rows[0].title, `Oak Tray ${word} / Wide`);
    equal(
      [found.rows[0].available, found.rows[0].onHand, found.rows[0].reserved, found.rows[0].low],
      [0, 0, 0, true],
    );

    const every = stockPage({ variantIds: [moved, unmoved], listed: [moved, unmoved] }, 1, 10);
    const movedOnly = stockPage({ variantIds: [moved, unmoved] }, 1, 10);
    const kept = stockPage({ variantIds: [moved], listed: [moved, unmoved] }, 1, 10);

    equal(every.levels.map((level) => [level.variantId, level.available]), [[unmoved, 0], [moved, 6]]);
    equal(movedOnly.levels.map((level) => level.variantId), [moved]);
    equal(kept.levels.map((level) => level.variantId), [moved]);

    const before = stockPage({}, 1, 1).total;

    equal(stockPage({ listed: [unmoved] }, 1, 1).total, before + 1);
    equal(load(request({}), RESPONSE).total, before + 1);

    receive(unmoved, 4);

    equal(stockPage({ listed: [unmoved] }, 1, 1).total, before + 1);
    equal(stockPage({ variantIds: [unmoved], listed: [unmoved] }, 1, 1).levels[0].available, 4);
  });

  test("inventoryQuery is a query string with the search, the low filter and the page", () => {
    equal(inventoryQuery("", false, 1), "?");
    equal(inventoryQuery("", false, 3), "?page=3");
    equal(inventoryQuery("tea towel", true, 1), "?q=tea%20towel&low=1");
    equal(inventoryQuery("a&b", true, 2), "?q=a%26b&low=1&page=2");
  });

  test("every link of the page is a query string on the page's own address", () => {
    setUp(true);

    const word = mark();

    for (let at = 0; at < 26; at++) {
      variant(`Linen Napkin ${word} ${at}`, `NAP-${at}`, null, 1);
    }

    const page = new Inventory({ data: load(request({ q: word, low: "1" }), RESPONSE) }).toHtml();
    const links = [...page.matchAll(/(?:href|action)='([^']*)'/g)].map((found) => found[1]);

    assert(links.includes(`?q=${word}&amp;low=1&amp;page=2`), `the second page is linked, got ${links}`);
    equal(links.filter((link) => !link.startsWith("?")), []);

    const none = new Inventory({ data: load(request({ q: mark() }), RESPONSE) }).toHtml();

    assert(none.includes("href='?'"), "the filters are cleared with an empty query");
    assert(!none.includes("href='/"), "a page with no rows links to no path");
  });

  test("a movement changes the units on hand or the units reserved, never both", () => {
    const changes = (kind: MovementKind, quantity: number) => {
      return [onHandChange({ kind, quantity }), reservedChange({ kind, quantity })];
    };

    // A sale is three movements: a hold, its release and the sale. Their
    // columns add up to one unit less on hand and none reserved.
    equal(changes(MovementKind.Reserved, -1), [null, 1]);
    equal(changes(MovementKind.Released, 1), [null, -1]);
    equal(changes(MovementKind.Sold, -1), [-1, null]);

    equal(changes(MovementKind.Received, 12), [12, null]);
    equal(changes(MovementKind.Adjusted, -3), [-3, null]);
    equal(changes(MovementKind.Returned, 2), [2, null]);
  });
});
