-- Remove the GrandRanker test article that was sent during webhook setup.
-- Safe to re-run: deleting a missing row does nothing.
DELETE FROM articles WHERE slug = 'test-webhook-article';
