import { AuthError, ForbiddenError, session } from "@elements/app";
import { StoreInventoryAction, VariantDescription } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.storeInventory`.
 */
export interface StoreInventoryOptions {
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
   * catalog's variantsById, mapped. photoUrl is the address of the photo,
   * which the app builds from its own photo route. A variant it leaves out
   * is shown by its id.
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
   * Returns the id of every variant the app sells, so the inventory page
   * lists a variant that has no stock movement yet, with zero units. An
   * app passes the ids of its catalog's variants. Without the hook the
   * page lists a variant once it has a movement.
   */
  listVariants?: () => string[] | Promise<string[]>;

  /**
   * The id of the signed-in user, or null. receive(), adjust() and
   * restock() store it on the movement they write.
   */
  currentUserId?: () => string | null | Promise<string | null>;
}

const DEFAULTS: Required<StoreInventoryOptions> = {
  lowStockAt: 5,
  reservationMinutes: 30,
};

/*
 * The actions a person who is not signed in may be allowed by the app's
 * hook. There are none: reading the stock and adjusting it are both the
 * merchant's. The stock functions an app calls from its own hooks, such as
 * reserve and commit, ask for no action.
 */
const PUBLIC_ACTIONS: StoreInventoryAction[] = [];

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
 * Throws a ForbiddenError unless the app's `authorize` hook returns true
 * for the action. With nobody signed in it throws an AuthError and the
 * hook is not asked. The package decides: a missing hook, false, no return
 * value or any other value refuses. An error the hook throws passes through
 * unchanged. The hook's answer is waited for, so a hook that reads the
 * user's roles from the database refuses before anything is loaded or
 * written. The build sends each call to authorizeAsync and awaits it.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: StoreInventoryAction): void {
  throw new Error("@elements/store-inventory: authorize() is called through authorizeAsync().");
}

/** @server */
export async function authorizeAsync(action: StoreInventoryAction): Promise<void> {
  // Nobody is signed in: the package refuses with the error a missing
  // sign-in gives, so an app's sign-in redirect answers it, and the hook is
  // not asked.
  if (!PUBLIC_ACTIONS.includes(action) && !session.isLoggedIn()) {
    throw new AuthError();
  }

  if (!hooks.authorize) {
    throw new ForbiddenError(
      "@elements/store-inventory: pass an authorize function to storeInventory.configure().",
    );
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * What the app's `describeVariants` hook says about each variant, in the
 * order of the ids. A variant the hook leaves out, and every variant when
 * no hook was passed, has its id as its title. The build sends each call to
 * describeVariantsAsync and awaits it.
 *
 * @server
 * @redirect to=describeVariantsAsync
 */
export function describeVariants(variantIds: string[]): VariantDescription[] {
  throw new Error(
    "@elements/store-inventory: describeVariants() is called through describeVariantsAsync().",
  );
}

/** @server */
export async function describeVariantsAsync(
  variantIds: string[],
): Promise<VariantDescription[]> {
  const described = new Map<string, VariantDescription>();

  if (hooks.describeVariants && variantIds.length > 0) {
    for (const each of await hooks.describeVariants(variantIds)) {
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
 * search words. With no hook nothing matches. The build sends each call to
 * findVariantsAsync and awaits it.
 *
 * @server
 * @redirect to=findVariantsAsync
 */
export function findVariants(query: string): string[] {
  throw new Error(
    "@elements/store-inventory: findVariants() is called through findVariantsAsync().",
  );
}

/** @server */
export async function findVariantsAsync(query: string): Promise<string[]> {
  if (!hooks.findVariants) {
    return [];
  }

  return await hooks.findVariants(query);
}

/**
 * The id of every variant the app's `listVariants` hook names. With no hook
 * it names none. The build sends each call to listVariantsAsync and awaits
 * it.
 *
 * @server
 * @redirect to=listVariantsAsync
 */
export function listVariants(): string[] {
  throw new Error(
    "@elements/store-inventory: listVariants() is called through listVariantsAsync().",
  );
}

/** @server */
export async function listVariantsAsync(): Promise<string[]> {
  if (!hooks.listVariants) {
    return [];
  }

  return await hooks.listVariants();
}

/**
 * The id of the signed-in user from the app's `currentUserId` hook, or null
 * when no hook was passed. The build sends each call to actingUserIdAsync
 * and awaits it.
 *
 * @server
 * @redirect to=actingUserIdAsync
 */
export function actingUserId(): string | null {
  throw new Error(
    "@elements/store-inventory: actingUserId() is called through actingUserIdAsync().",
  );
}

/** @server */
export async function actingUserIdAsync(): Promise<string | null> {
  if (!hooks.currentUserId) {
    return null;
  }

  return (await hooks.currentUserId()) ?? null;
}
