-- create store inventory
--
-- Stock per variant as a ledger of movements, in its own schema. A row of
-- storeInventory.movements is one change to the stock of a variant, and no
-- table holds a count. The units on hand are the sum of the received,
-- adjusted, sold and returned movements of a variant. The units available to
-- sell are the sum of all of its movements: holding stock for an order writes
-- a reserved movement of minus the quantity, and letting it go writes a
-- released movement of plus the quantity. storeInventory.reservations has
-- one row per held line, with when it expires and how it ended. A trigger
-- refuses a write that would leave a variant with less than zero available.
--
-- Every statement can run twice without error, and names only the
-- storeInventory schema.

create schema if not exists storeInventory;

-- received is stock that arrived. adjusted is a correction after a count, up
-- or down. reserved holds units for an order that is not paid yet, and
-- released lets held units go. sold takes units out for a paid order.
-- returned puts units back after a refund.
do $$
begin
  create type storeInventory.movementKind as enum (
    'received',
    'adjusted',
    'reserved',
    'released',
    'sold',
    'returned'
  );
exception
  when duplicate_object then null;
end;
$$;

-- open still holds its units. committed became a sale. released let its
-- units go, because the order was canceled or the hold expired.
do $$
begin
  create type storeInventory.reservationStatus as enum ('open', 'committed', 'released');
exception
  when duplicate_object then null;
end;
$$;

create or replace function storeInventory.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists storeInventory.movements (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),

  -- A movement is never changed, so this stays equal to createdAt. Every
  -- table has the column.
  updatedAt timestamptz not null default now(),

  -- The id of a storeCatalog.variants row. The catalog is another package,
  -- so there is no foreign key.
  variantId uuid not null,
  kind storeInventory.movementKind not null,

  -- Units added to what is available, or with a minus sign, taken from it.
  quantity integer not null,

  -- The id of the record the movement belongs to in another package, such
  -- as a storeOrders.orders row. Null for stock a person received or
  -- counted.
  reference uuid,

  -- What a person wrote about the movement. Null when nothing was written.
  note text,

  -- The id of the app's user who made the movement. Null for a movement
  -- the store made itself, such as a sale.
  userId uuid,
  occurredAt timestamptz not null default now(),

  constraint movementsNoteWritten check (note <> ''),

  -- Each kind moves stock one way. An adjustment goes either way and is
  -- never nothing.
  constraint movementsQuantitySign check (
    (kind = 'received' and quantity > 0)
    or (kind = 'adjusted' and quantity <> 0)
    or (kind = 'reserved' and quantity < 0)
    or (kind = 'released' and quantity > 0)
    or (kind = 'sold' and quantity < 0)
    or (kind = 'returned' and quantity > 0)
  ),

  -- A hold, its release, a sale and a return each belong to an order.
  constraint movementsReferenceNamed check (
    reference is not null
    or kind = 'received'
    or kind = 'adjusted'
  )
);

create or replace trigger movementsTouchUpdatedAt
  before update on storeInventory.movements
  for each row execute function storeInventory.touchUpdatedAt();

create index if not exists movementsVariantIdOccurredAt
  on storeInventory.movements (variantId, occurredAt desc);

create index if not exists movementsReference
  on storeInventory.movements (reference)
  where reference is not null;

-- Holds the two rules of the ledger of movements. A movement is never
-- changed: a correction is a new movement. And the movements of a variant
-- never sum to less than zero, so a unit cannot be sold twice. Before it
-- sums, it takes the lock of the variant for the rest of the transaction, so
-- two writes for one variant run one after the other and the second sees the
-- first. A write that can only raise the sum is let through without the lock.
create or replace function storeInventory.checkAvailable()
returns trigger
language plpgsql
as $$
declare
  changed uuid;
  remaining bigint;
begin
  if tg_op = 'UPDATE' then
    raise exception 'A stock movement is never changed. Write a new movement.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then
    if old.quantity < 0 then
      return null;
    end if;

    changed := old.variantId;
  else
    if new.quantity > 0 then
      return null;
    end if;

    changed := new.variantId;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(changed::text, 0));

  select coalesce(sum(quantity), 0)
  into remaining
  from storeInventory.movements
  where variantId = changed;

  if remaining < 0 then
    raise exception 'Variant % would have % available. Stock cannot go below zero.', changed, remaining
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

create or replace trigger movementsCheckAvailable
  after insert or update or delete on storeInventory.movements
  for each row execute function storeInventory.checkAvailable();

create table if not exists storeInventory.reservations (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The id of the record the units are held for in another package, such as
  -- a storeOrders.orders row.
  reference uuid not null,

  -- The id of a storeCatalog.variants row.
  variantId uuid not null,
  quantity integer not null,
  reservedAt timestamptz not null default now(),

  -- From this instant on, the next hold on the variant, or the app's
  -- releaseExpired job, lets the units go.
  expiresAt timestamptz not null,
  status storeInventory.reservationStatus not null default 'open',

  -- When the reservation became a sale or let its units go. Null while it
  -- is open.
  endedAt timestamptz,

  constraint reservationsQuantity check (quantity > 0),
  constraint reservationsExpiresLater check (expiresAt > reservedAt),
  constraint reservationsEnded check ((status = 'open') = (endedAt is null))
);

create or replace trigger reservationsTouchUpdatedAt
  before update on storeInventory.reservations
  for each row execute function storeInventory.touchUpdatedAt();

create index if not exists reservationsReference
  on storeInventory.reservations (reference);

create index if not exists reservationsOpenVariantId
  on storeInventory.reservations (variantId, expiresAt)
  where status = 'open';

create index if not exists reservationsOpenExpiresAt
  on storeInventory.reservations (expiresAt)
  where status = 'open';
