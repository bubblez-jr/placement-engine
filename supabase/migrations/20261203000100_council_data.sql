-- Placement Engine, phase C.3: the council's supplier list becomes shared
-- reference data that an authorised member imports through the API (preview,
-- then apply exactly that, sealed in the chain). Suppliers are added or
-- updated, never deleted: records and properties refer to them, and a supplier
-- is withdrawn by marking it not approved.
--
-- Idempotent: safe to run again, and on a database at the phase B state.

grant insert (council_id, id, body) on placement.suppliers to placement_app;
grant update (body) on placement.suppliers to placement_app;
revoke delete on placement.suppliers from placement_app;
