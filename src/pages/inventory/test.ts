import { Request, Response, test, assert, equal } from "@elements/app";
import { configure } from "../../configure";
import { StoreInventoryAction } from "../../models";
import { receive, reserve } from "../../services";
import load from "./index";
import { Inventory } from "./template";

const RESPONSE = {} as unknown as Response;

function request(query: Record<string, string>): Request {
  return { params: {}, query } as unknown as Request;
}

/* The catalog as an app's describeVariants hook would answer from it. */
const TITLES: Record<string, { title: string; sku: string; photoUrl: string | null }> = {};

function variant(title: string, sku: string, photoUrl: string | null, units: number): string {
  const variantId = crypto.randomUUID();

  TITLES[variantId] = { title, sku, photoUrl };
  receive(variantId, units);

  return variantId;
}

function setUp(allowAdjust: boolean): void {
  configure({ path: "/admin/stock", lowStockAt: 3 }, {
    authorize: (action) => {
      if (!allowAdjust && action !== StoreInventoryAction.Read) {
        throw new Error("read only");
      }
    },

    describeVariants: async (variantIds) => {
      await Promise.resolve();

      return variantIds
        .filter((variantId) => TITLES[variantId] !== undefined)
        .map((variantId) => ({ variantId, ...TITLES[variantId] }));
    },
  });
}

test("inventory page", () => {
  test("load has each variant with its description and counts, in the order of the titles", () => {
    setUp(true);

    const pot = variant("Zinc Pot / Large", "POT-L", "/photos/pot?v=1", 9);
    const mug = variant("Alder Mug / Moss", "MUG-MOSS", null, 4);

    reserve(crypto.randomUUID(), [{ variantId: mug, quantity: 2 }]);

    const data = load(request({ q: "mug", low: "1" }), RESPONSE);
    const mine = data.rows.filter((row) => row.variantId === pot || row.variantId === mug);

    equal(data.title, "Inventory");
    equal(data.path, "/admin/stock");
    equal(data.filter, { query: "mug", lowOnly: true });
    equal(data.canAdjust, true);

    equal(mine, [
      {
        variantId: mug,
        onHand: 4,
        available: 2,
        reserved: 2,
        lowStockAt: 3,
        low: true,
        title: "Alder Mug / Moss",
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
        title: "Zinc Pot / Large",
        sku: "POT-L",
        photoUrl: "/photos/pot?v=1",
      },
    ]);
  });

  test("a variant the hook does not describe is listed by its id", () => {
    setUp(true);

    const unknown = crypto.randomUUID();

    receive(unknown, 1);

    const row = load(request({}), RESPONSE).rows.find((each) => each.variantId === unknown);

    equal(row?.title, unknown);
    equal(row?.sku, "");
    equal(row?.photoUrl, null);
  });

  test("the page lists the variants with counts, a status and an Adjust button", () => {
    setUp(true);

    const pot = variant("Zinc Pot / Large", "POT-L", "/photos/pot?v=1", 9);
    const mug = variant("Alder Mug / Moss", "MUG-MOSS", null, 2);
    const data = load(request({}), RESPONSE);

    data.rows = data.rows.filter((row) => row.variantId === pot || row.variantId === mug);

    const page = new Inventory({ data }).toHtml();

    assert(page.includes("<h1>Inventory</h1>"), "the page has its heading");
    assert(page.includes("2 variants, 1 low on stock"), "the summary counts the variants");
    assert(page.includes("Zinc Pot / Large"), "a variant is listed by its title");
    assert(page.includes("MUG-MOSS"), "a variant has its SKU");
    assert(page.includes("src='/photos/pot?v=1'"), "a variant has its photo");
    assert(page.includes("Low"), "a low variant is marked");
    assert(page.includes("In stock"), "a stocked variant is marked");
    assert(page.includes("Adjust"), "a row has its Adjust button");
  });

  test("the search and the low switch narrow the rows", () => {
    setUp(true);

    const pot = variant("Zinc Pot / Large", "POT-L", null, 9);
    const mug = variant("Alder Mug / Moss", "MUG-MOSS", null, 2);
    const data = load(request({ q: "pot-l" }), RESPONSE);

    data.rows = data.rows.filter((row) => row.variantId === pot || row.variantId === mug);

    const searched = new Inventory({ data }).toHtml();

    assert(searched.includes("Zinc Pot / Large"), "the search matches a SKU");
    assert(!searched.includes("Alder Mug / Moss"), "the search leaves out the other variant");

    data.filter = { query: "", lowOnly: true };

    const low = new Inventory({ data }).toHtml();

    assert(low.includes("Alder Mug / Moss"), "low only keeps the low variant");
    assert(!low.includes("Zinc Pot / Large"), "low only leaves out the stocked variant");

    data.filter = { query: "nothing like this", lowOnly: false };

    assert(new Inventory({ data }).toHtml().includes("No variant matches."), "no match is said");
  });

  test("a session that may not adjust gets the list without Adjust buttons", () => {
    setUp(false);

    const pot = variant("Zinc Pot / Large", "POT-L", null, 9);
    const data = load(request({}), RESPONSE);

    data.rows = data.rows.filter((row) => row.variantId === pot);

    const page = new Inventory({ data }).toHtml();

    equal(data.canAdjust, false);
    assert(page.includes("Zinc Pot / Large"), "the variant is listed");
    assert(!page.includes("store-inventory-adjust"), "there is no Adjust button");
  });

  test("with no stock the page says so", () => {
    setUp(true);

    const data = load(request({}), RESPONSE);

    data.rows = [];

    assert(new Inventory({ data }).toHtml().includes("No stock yet."), "the empty state shows");
  });
});
