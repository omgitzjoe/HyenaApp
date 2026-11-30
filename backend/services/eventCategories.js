const { ReviewError } = require('./publishError');

const aliases = new Map(Object.entries({
    entertainment: ['entertainment', 'music', 'live music', 'concert', 'concerts', 'comedy', 'movies', 'film', 'games', 'gaming', 'nightlife'],
    arts: ['art', 'arts', 'arts and crafts', 'crafts', 'visual arts', 'performing arts', 'theater', 'theatre', 'dance', 'art exhibit'],
    fitness: ['fitness', 'sports', 'recreation', 'outdoors', 'outdoor recreation', 'exercise', 'yoga', 'running', 'hiking', 'wellness'],
    food: ['food', 'food and drink', 'food and beverage', 'dining', 'cooking', 'farmers market'],
    family: ['family', 'family friendly', 'kids', 'kids and family', 'kids and family all', 'children', 'youth', 'all ages', 'storytime', 'story time']
}).flatMap(([slug, labels]) => labels.map(label => [label, slug])));

function categorySlugs(tags = []) {
    return [...new Set(tags.map(tag => String(tag).normalize('NFKC').toLowerCase()
        .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim())
        .map(label => aliases.get(label)).filter(Boolean))].sort();
}

async function feedCategoryIndex(db) {
    const { rows } = await db.query("SELECT id,slug FROM categories WHERE slug<>'other'");
    return new Map(rows.map(({id, slug}) => [slug, id]));
}

function feedCategoryIds(index, item) {
    return (item.categorySlugs || []).map(slug => index.get(slug)).filter(Boolean);
}

// Other stays available as a discovery filter; older clients may still send its ID.
const oldOtherId = 'e9d8a249-4259-4b2f-93dc-d75876f293da';
async function assignableCategories(db, ids, lock = false) {
    const wanted = ids.filter(id => id !== oldOtherId);
    if (!wanted.length) return [];
    const { rows } = await db.query(
        'SELECT id,slug FROM categories WHERE id=ANY($1::uuid[])' + (lock ? ' FOR KEY SHARE' : ''), [wanted]
    );
    const found = new Map(rows.map(({id, slug}) => [id, slug]));
    if (found.size !== wanted.length) throw new ReviewError(400, 'INVALID_CATEGORIES', 'Choose existing categories.');
    return wanted.filter(id => found.get(id) !== 'other');
}

module.exports = { categorySlugs, feedCategoryIndex, feedCategoryIds, assignableCategories, oldOtherId };
