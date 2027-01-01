-- Where a web player came from on their first visit: the link's utm_source, or the host of the site that linked to the
-- game. One value per install; an event's source is looked up here (the ev view in src/db.ts), so events don't grow.
ALTER TABLE install_log ADD COLUMN source TEXT;
