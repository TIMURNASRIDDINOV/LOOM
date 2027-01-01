/* Cloudflare Pages Function: GET /design/<id>.

   Serves design.html with this design's title, description, share picture,
   price and Product data already in the HTML, for link previews and search
   engines. The page's own script (assets/design.js) then draws the same thing
   live. Unknown id: the same page with status 404. API down: the plain page.
   `_headers` does not apply to Functions, so the headers are set here. */

const SITE = 'https://loomdesign.uz'
const API = 'https://api.loomdesign.uz'
const TEE = 'tshirt-regular'

async function get(api, path) {
  const r = await fetch(api + path, { signal: AbortSignal.timeout(3000) })
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
  return r.json()
}

/* ponytail: reads the public list, 40 a page, at most 10 pages (400 prints);
   past that an id that is not found is treated as "API down", not as 404. Add
   GET /api/artworks/:id to the API before the list gets there. */
async function findArtwork(api, id) {
  for (let page = 1, seen = 0; page <= 10; page++) {
    const { items, total } = await get(api, `/api/artworks?page=${page}`)
    const hit = items.find((a) => a.id === id)
    if (hit) return hit
    seen += items.length
    if (!items.length || seen >= total) return null
  }
  throw new Error('more than 400 artworks')
}

export async function onRequestGet({ request, env, params }) {
  const url = new URL(request.url)
  const api = env.API_BASE || API
  const page = await env.ASSETS.fetch(new URL('/design', url))
  const id = /^[1-9]\d{0,8}$/.test(params.id) ? Number(params.id) : 0

  let art = null
  let tee = null
  let down = false
  if (id) {
    try {
      ;[art, tee] = await Promise.all([findArtwork(api, id), get(api, `/api/products/${TEE}`)])
    } catch (err) {
      console.error('[design]', err.message)
      down = true
    }
  }

  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=0, must-revalidate',
    'x-content-type-options': 'nosniff',
  }
  if (down) return new Response(page.body, { status: 200, headers })

  const rewriter = new HTMLRewriter()
  const text = (sel, value) => rewriter.on(sel, { element(e) { e.setInnerContent(value) } }) // escapes
  const attr = (sel, name, value) => rewriter.on(sel, { element(e) { e.setAttribute(name, value) } })

  if (!art) {
    text('title', 'Такого рисунка нет — LOOM')
    rewriter.on('head', { element(e) { e.append('<meta name="robots" content="noindex">', { html: true }) } })
    return rewriter.transform(new Response(page.body, { status: 404, headers }))
  }

  const price = Number(tee.price) + Number(art.markup || 0)
  const sum = `${String(price).replace(/\B(?=(\d{3})+$)/g, ' ')} сум`
  const title = `${art.title} — футболка с принтом | LOOM`
  const by = art.author ? ` Рисунок ${art.author}.` : ''
  const about = `Футболка oversize с принтом ${art.title}, ${sum}.${by} Белая или чёрная, доставка по Ташкенту.`
  const link = `${SITE}/design/${id}`
  const image = `${API}/api/files/share/v1/${art.image_key}`
  const product = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: `Футболка с принтом ${art.title}`,
    description: about,
    image: [image],
    url: link,
    sku: `${TEE}-${id}`,
    brand: { '@type': 'Brand', name: 'LOOM' },
    offers: { '@type': 'Offer', url: link, price: String(price), priceCurrency: 'UZS', availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition' },
  }

  text('title', title)
  attr('meta[name="description"]', 'content', about)
  attr('link[rel="canonical"]', 'href', link)
  attr('meta[property="og:title"]', 'content', title)
  attr('meta[property="og:description"]', 'content', about)
  attr('meta[property="og:url"]', 'content', link)
  attr('meta[property="og:image"]', 'content', image)
  text('#ds-name', art.title)
  text('#ds-price', sum)
  rewriter.on('head', {
    element(e) {
      const meta = [['og:image:width', 1200], ['og:image:height', 1200], ['product:price:amount', price], ['product:price:currency', 'UZS']]
      e.append(meta.map(([k, v]) => `<meta property="${k}" content="${v}">`).join(''), { html: true })
      // "<" is the only character that can end a script element early
      e.append(`<script type="application/ld+json">${JSON.stringify(product).replace(/</g, '\\u003c')}</script>`, { html: true })
    },
  })
  return rewriter.transform(new Response(page.body, { status: 200, headers }))
}
