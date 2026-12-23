import { ForbiddenError } from "@elements/app";
import { StoreInventoryAction, VariantDescription } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.storeInventory`.
 */
export interface StoreInventoryOptions {
  /** The path the app routes the inventory page at. */
  path?: string;

  /** A variant with this many units available, or fewer, is low on stock. */
  lowStockAt?: number;

  /** How many minutes reserve() holds stock when it is given no expiresAt. */
  reservationMinutes?: number;
}

/** Functions the app passes to the inventory. */
export interface StoreInventoryHooks {
  /**
   * Decides whether the current session may take an action. It is given
   * the action and returns true to allow it. Anything else refuses: false,
   * no return value, a throw, or no hook at all. It may throw an AuthError
   * so a signed-out person is sent to sign in. The inventory page's load
   * and every `@rpc` function call it first.
   * The stock functions an app calls from its own hooks (reserve, commit,
   * release, available and the rest) do not call it.
   */
  authorize?: (action: StoreInventoryAction) => boolean | Promise<boolean>;

  /**
   * Returns the title, SKU and photo of each variant, for the inventory
   * page and for the message of an OutOfStockError. An app passes the
   * catalog's variantsById, mapped. A variant it leaves out is shown by its
   * id.
   */
  describeVariants?: (variantIds: string[]) => VariantDescription[] | Promise<VariantDescription[]>;

  /**
   * Returns the ids of the variants whose title or SKU matches the words a
   * person typed in the inventory page's search. The titles are the app's,
   * so the app searches them, and the page then reads the stock of those
   * ids. An app passes a search of its catalog. Without the hook the page
   * has no search field.
   */
  findVariants?: (query: string) => string[] | Promise<string[]>;

  /**
   * The id of the signed-in user, or null. receive(), adjust() and
   * restock() store it on the movement they write.
   */
  currentUserId?: () => string | null | Promise<string | null>;
}

const DEFAULTS: Required<StoreInventoryOptions> = {
  path: "/inventory",
  lowStockAt: 5,
  reservationMinutes: 30,
};

let options: Required<StoreInventoryOptions> = DEFAULTS;

let hooks: StoreInventoryHooks = {};

/**
 * Sets the options and hooks. Call it in the app's setup/packages.ts, which
 * the web server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: StoreInventoryOptions, fns?: StoreInventoryHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function storeInventoryOptions(): Required<StoreInventoryOptions> {
  return options;
}

/**
 * Returns the value of a hook that may be async. A hook the app passes can
 * query the database, and the build then makes it async. The build awaits
 * this call, so the functions that call hooks are written like the rest of
 * the package, without `await`.
 *
 * @redirect to=settleAsync
 */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

/**
 * Throws a ForbiddenError unless the app's `authorize` hook returns true
 * for the action. The package decides: a missing hook, false, no return
 * value or any other value refuses. An error the hook throws passes through
 * unchanged. The hook's answer is waited for, so a hook that reads the
 * user's roles from the database refuses before anything is loaded or
 * written.
 *
 * @server
 */
export function authorize(action: StoreInventoryAction): void {
  if (!hooks.authorize) {
    throw new ForbiddenError(
      "@elements/store-inventory: pass an authorize function to storeInventory.configure().",
    );
  }

  if (settle(hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * What the app's `describeVariants` hook says about each variant, in the
 * order of the ids. A variant the hook leaves out, and every variant when
 * no hook was passed, has its id as its title.
 *
 * @server
 */
export function describeVariants(variantIds: string[]): VariantDescription[] {
  const described = new Map<string, VariantDescription>();

  if (hooks.describeVariants && variantIds.length > 0) {
    for (const each of settle(hooks.describeVariants(variantIds))) {
      described.set(each.variantId, each);
    }
  }

  return variantIds.map((variantId) => {
    return described.get(variantId) ?? { variantId, title: variantId, sku: "", photoUrl: null };
  });
}

/**
 * Whether the app passed a `findVariants` hook, so the inventory page can
 * search by title and SKU.
 *
 * @server
 */
export function canFindVariants(): boolean {
  return hooks.findVariants !== undefined;
}

/**
 * The ids of the variants the app's `findVariants` hook matches to the
 * search words. With no hook nothing matches.
 *
 * @server
 */
export function findVariants(query: string): string[] {
  if (!hooks.findVariants) {
    return [];
  }

  return settle(hooks.findVariants(query));
}

/**
 * The id of the signed-in user from the app's `currentUserId` hook, or null
 * when no hook was passed.
 *
 * @server
 */
export function actingUserId(): string | null {
  if (!hooks.currentUserId) {
    return null;
  }

  return settle(hooks.currentUserId()) ?? null;
}
