-- Phase 6: the European Central Bank's daily reference rates, as units of each currency per euro (the euro itself is 1
-- and not stored). Deployment-wide: written by the fx job (src/jobs/fx.ts) and read by key, a currency then a range of
-- days, when revenue is converted into the reporting currency (the setting "currency", src/fx.ts).
CREATE TABLE fx_rates (day TEXT NOT NULL, currency TEXT NOT NULL, per_eur REAL NOT NULL, PRIMARY KEY (currency, day)) WITHOUT ROWID;
