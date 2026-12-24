import { AuthError, ForbiddenError, session, test, assert, equal, throws } from "@elements/app";
import { authorize, configure } from "./configure";
import { StoreInventoryAction } from "./models";

/* The roles each user holds, as an app's users table has them. */
const ROLES = new Map<string, string[]>();

/*
 * A stand-in for `@elements/auth`, which this package does not import.
 * requireRoles throws an AuthError when nobody is signed in and a
 * ForbiddenError when the signed-in user lacks a role, as the package's
 * does.
 */
const auth = {
  requireRoles(roles: string[]): void {
    if (!session.isLoggedIn()) {
      throw new AuthError();
    }

    const held = ROLES.get(session.userId()) ?? [];

    if (!roles.every((role) => held.includes(role))) {
      throw new ForbiddenError();
    }
  },
};

/* The authorize hook of the README's Setup, as it is written there. */
function readmeAuthorize(action: StoreInventoryAction): boolean {
  switch (action) {
    case StoreInventoryAction.Read:
    case StoreInventoryAction.Adjust:
      auth.requireRoles(["staff"]);

      return true;

    default:
      return false;
  }
}

const ACTIONS = [StoreInventoryAction.Read, StoreInventoryAction.Adjust];

function signIn(roles: string[]): void {
  const userId = crypto.randomUUID();

  ROLES.set(userId, roles);
  session.login(userId);
}

test("the readme's authorize example", () => {
  test("nobody is refused both actions", () => {
    configure({}, { authorize: readmeAuthorize });

    for (const action of ACTIONS) {
      assert(throws(() => authorize(action)) instanceof AuthError, StoreInventoryAction[action]);
    }
  });

  test("a signed-in user with no role is refused both actions", () => {
    configure({}, { authorize: readmeAuthorize });
    signIn([]);

    for (const action of ACTIONS) {
      assert(throws(() => authorize(action)) instanceof ForbiddenError, StoreInventoryAction[action]);
    }
  });

  test("a user who holds the staff role is allowed, and an action the example does not name is refused", () => {
    configure({}, { authorize: readmeAuthorize });
    signIn(["staff"]);

    for (const action of ACTIONS) {
      authorize(action);
    }

    equal(readmeAuthorize(99 as StoreInventoryAction), false);
    assert(throws(() => authorize(99 as StoreInventoryAction)) instanceof ForbiddenError);
  });
});
