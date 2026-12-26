-- The vocabulary holds every expression in the collection, so reservations of
-- known expressions are caught as duplicates. Only entries from the decks the
-- owner chose for conversation are offered to Claude by get_vocabulary.

ALTER TABLE vocabulary ADD COLUMN for_conversation INTEGER NOT NULL DEFAULT 1 CHECK (for_conversation IN (0, 1));
ALTER TABLE vocabulary_staging ADD COLUMN for_conversation INTEGER NOT NULL DEFAULT 1 CHECK (for_conversation IN (0, 1));

CREATE INDEX vocabulary_for_conversation ON vocabulary (for_conversation);
