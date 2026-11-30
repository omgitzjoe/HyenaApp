-- Keep Other's ID for saved discovery filters. Remove only explicit tag links.
DELETE FROM experience_categories ec
USING categories c
WHERE ec.category_id = c.id AND c.slug = 'other';

-- Preserve the original request for idempotent replay, but clear the editable tag.
WITH updates AS (
    SELECT s.id, (s.payload #> '{event,categoryIds}')
        - ARRAY[c.id::text, 'e9d8a249-4259-4b2f-93dc-d75876f293da'] AS tags
    FROM event_submissions s CROSS JOIN categories c
    WHERE c.slug = 'other' AND jsonb_typeof(s.payload #> '{event,categoryIds}') = 'array'
)
UPDATE event_submissions s
SET payload = jsonb_set(s.payload, '{event,categoryIds}', updates.tags),
    revision = s.revision + 1
FROM updates WHERE s.id = updates.id AND s.payload #> '{event,categoryIds}' <> updates.tags;
