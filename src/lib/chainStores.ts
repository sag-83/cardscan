/**
 * Big chains and brand stores that are never a wholesale customer: Signet's
 * banners (Kay, Jared, Zales…), other national jewelry chains, designer
 * brand boutiques, fashion / accessory brands and department stores.
 * Google calls all of them "jewelry store", so they're dropped from the
 * "stores to visit" lists here — independent jewelers are what's left.
 *
 * Matching is on whole words of the store name, so "Kay Jewelers" is a
 * chain but "Kaye's Fine Jewelry" is not.
 */

const CHAIN_PATTERNS: string[] = [
  // Signet Jewelers' banners
  'kay jewelers', 'kay outlet', 'kay', 'jared', 'jared the galleria of jewelry', 'zales', 'zale',
  'peoples jewellers', 'banter by piercing pagoda', 'piercing pagoda', 'diamonds direct',
  'blue nile', 'james allen', 'rocksbox', 'sterling jewelers', 'gordons jewelers', 'ernest jones',
  // other national / regional jewelry chains
  'helzberg', 'helzberg diamonds', 'ben bridge', 'shane co', 'shane company', 'fred meyer jewelers',
  'littman jewelers', 'reeds jewelers', 'robbins brothers', 'brilliant earth', 'charm diamond centers',
  'the jewelry exchange', 'jewelry exchange', 'diamond hall', 'mayors', 'mayors jewelers', 'tourneau', 'bucherer',
  'ross simons', 'de beers', 'chow tai fook', 'lovisa', 'claires', 'icing', 'things remembered',
  'pandora', 'swarovski', 'alex and ani', 'kendra scott', 'gorjana', 'mejuri', 'catbird', 'monica vinader',
  'ana luisa', 'brighton collectibles', 'james avery', 'james avery artisan jewelry', 'david yurman', 'john hardy',
  'tiffany', 'tiffany and co', 'cartier', 'bvlgari', 'bulgari', 'van cleef and arpels', 'van cleef',
  'harry winston', 'graff diamonds', 'chopard', 'piaget', 'messika', 'boucheron', 'chaumet', 'mikimoto', 'pomellato',
  'roberto coin', 'marco bicego', 'john varvatos',
  // watch brand boutiques
  'rolex boutique', 'omega boutique', 'tag heuer', 'breitling', 'movado', 'movado company store',
  'fossil', 'swatch', 'cartier boutique', 'panerai', 'hublot', 'iwc', 'longines', 'tissot',
  // fashion / designer brands
  'michael kors', 'coach', 'coach outlet', 'kate spade', 'kate spade new york', 'tory burch', 'chanel',
  'louis vuitton', 'gucci', 'hermes', 'dior', 'burberry', 'prada', 'versace', 'fendi', 'saint laurent',
  'ysl', 'balenciaga', 'givenchy', 'ferragamo', 'salvatore ferragamo', 'montblanc', 'guess', 'aldo',
  'h and m', 'zara', 'forever 21', 'francescas', 'charming charlie', 'spencers', 'hot topic',
  'vera bradley', 'lululemon', 'nike', 'adidas', 'skechers', 'ugg', 'calvin klein', 'tommy hilfiger',
  'ralph lauren', 'polo ralph lauren', 'armani', 'armani exchange', 'hugo boss', 'steve madden',
  'sunglass hut', 'apple store',
  // department / big-box / warehouse stores
  'macys', 'jcpenney', 'jcpenney jewelry', 'jc penney', 'kohls', 'walmart', 'walmart supercenter',
  'target', 'costco', 'costco wholesale', 'sams club', 'bjs', 'bjs wholesale club', 'nordstrom',
  'nordstrom rack', 'bloomingdales', 'saks', 'saks fifth avenue', 'saks off 5th', 'neiman marcus',
  'lord and taylor', 'dillards', 'belk', 'sears', 'boscovs', 'tj maxx', 'tjmaxx', 'marshalls',
  'burlington', 'ross dress for less', 'homegoods', 'century 21', 'qvc', 'jtv',
  'jewelry television', 'bergdorf goodman', 'barneys', 'von maur', 'bealls', 'stein mart',
  // pawn chains
  'ezpawn', 'cash america', 'first cash', 'value pawn', 'pawn america',
]

/** "Macy's Fine Jewelry" → "macys fine jewelry". */
function normName(name: string): string {
  return name.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const CHAIN_RE = new RegExp(
  `(?:^| )(?:${[...new Set(CHAIN_PATTERNS)].map(normName).sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?: |$)`,
)

/** Words that turn a brand name into an independent shop ("Rolex repair", "Kay's Jewelry & Repair"). */
const NOT_A_CHAIN = /\b(repair|repairs|watch repair|authorized|official rolex retailer)\b/

/**
 * True for big chains / brand / department stores. Short one-word brands
 * ("kay", "coach", "target") only count when the name starts with them, so
 * "Maria Kay Designs" stays in.
 */
export function isChainStore(name: string): boolean {
  const n = normName(name)
  if (!n) return false
  if (NOT_A_CHAIN.test(n)) return false
  const m = CHAIN_RE.exec(n)
  if (!m) return false
  const hit = m[0].trim()
  // Single short words must lead the name (avoids "Maria Kay Designs").
  if (!hit.includes(' ') && hit.length <= 6) return n === hit || n.startsWith(`${hit} `)
  return true
}

/**
 * Businesses Google files under "jewelry store" that aren't a retail
 * jewelry shop to sell to: casting / manufacturing / refining, trade
 * suppliers, gold buyers and pawn, beads & crafts, piercing / permanent
 * jewelry studios, costume / fashion accessories, labs and appraisers.
 */
const NOT_A_SHOP = new RegExp(`(?:^| )(?:${[
  'casting', 'castings', 'caster', 'casters', 'cast', 'foundry', 'manufacturing', 'manufacturer', 'manufacturers',
  'mfg', 'mfr', 'factory', 'refinery', 'refiners', 'refining', 'smelting', 'assay', 'assayers', 'plating',
  'polishing', 'polishers', 'setting service', 'stone setting', 'model making', 'cad cam', 'cad design', '3d printing',
  'findings', 'supplies', 'supply', 'supplier', 'suppliers', 'tools', 'tool', 'equipment', 'packaging', 'displays',
  'display', 'wholesale', 'wholesaler', 'wholesalers', 'distributor', 'distributors', 'importer', 'importers',
  'exporter', 'exporters', 'trading', 'trade only', 'b2b', 'diamond cutters', 'cutting works', 'lapidary',
  'we buy gold', 'cash for gold', 'gold buyers', 'gold buyer', 'buy gold', 'pawn', 'pawnshop', 'pawn shop', 'pawnbroker',
  'pawnbrokers', 'coin', 'coins', 'bullion', 'precious metals', 'scrap',
  'beads', 'bead', 'beading', 'crafts', 'craft', 'hobby',
  'piercing', 'piercings', 'tattoo', 'body jewelry', 'permanent jewelry', 'permanent bracelets', 'grillz', 'grills',
  'costume jewelry', 'fashion jewelry', 'fashion accessories', 'accessories', 'boutique and gifts', 'gift shop', 'gifts',
  'laboratory', 'gemological', 'gem lab', 'appraisal', 'appraisals', 'appraiser', 'appraisers', 'engraving', 'trophies',
  'trophy', 'school', 'academy', 'institute', 'studio space',
].map(normName).sort((a, b) => b.length - a.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?: |$)`)

export function isNotARetailShop(name: string): boolean {
  return NOT_A_SHOP.test(normName(name))
}

/** Left out of "stores to visit": chains/brands and non-shop businesses. */
export function isUnwantedStore(name: string): boolean {
  return isChainStore(name) || isNotARetailShop(name)
}
