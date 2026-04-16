const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const SELLER_URL = "https://www.ebay.com/usr/mabletoys";
const CACHE_TTL_MS = 15 * 60 * 1000;

let cache = {
  expiresAt: 0,
  data: null,
  staleData: null,   // last known-good snapshot — served when a live refresh is blocked
  retryAfter: 0,     // don't hammer eBay while blocked; wait before retrying
};

const itemImageCache = new Map();

function getText(value) {
  if (!value) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(getText).filter(Boolean).join(" ");
  }

  if (value.text) {
    return value.text;
  }

  if (value.textSpans) {
    return value.textSpans.map((span) => span.text).filter(Boolean).join(" ");
  }

  if (value.formattedText) {
    return getText(value.formattedText);
  }

  return "";
}

function extractModule(html, key) {
  const marker = `"${key}":`;
  const start = html.indexOf(marker);

  if (start === -1) {
    throw new Error(`Could not find ${key} in eBay page response.`);
  }

  const braceStart = html.indexOf("{", start);

  if (braceStart === -1) {
    throw new Error(`Could not find object start for ${key}.`);
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = braceStart; index < html.length; index += 1) {
    const character = html[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }

      continue;
    }

    if (character === "\"") {
      inString = true;
      continue;
    }

    if (character === "{") {
      depth += 1;
      continue;
    }

    if (character === "}") {
      depth -= 1;

      if (depth === 0) {
        return JSON.parse(html.slice(braceStart, index + 1));
      }
    }
  }

  throw new Error(`Unbalanced JSON while parsing ${key}.`);
}

function getPageCount(html) {
  const matches = [...html.matchAll(/_pgn=(\d+)/g)].map((match) => Number(match[1]));
  const pageCount = matches.length ? Math.max(...matches) : 1;

  return Math.min(pageCount, 8);
}

function buildListing(card, position) {
  const timer = card.__search?.timer;
  const title = getText(card.title);
  const imageUrl = card.image?.URL || "";
  const galleryImageUrls = [
    card.image?.URL,
    ...(card.additionalImages || []).map((image) => image?.URL),
    ...(card.thumbnailImages || []).map((image) => image?.URL),
  ]
    .filter(Boolean)
    .map(normalizeImageUrl);
  const price = getText(card.displayPrice);
  const bidCount = getText(card.bidCount);
  const timeLeft = getText(timer?.formattedText || card.displayTime);
  const quantity = getText(card.quantity);
  const location = getText(card.__search?.itemLocation);
  const endTime = timer?.endTime?.value || null;
  const isAuction = Boolean(endTime || bidCount);

  return {
    id: card.listingId || card.id || `${position}-${title}`,
    title,
    imageUrl: imageUrl ? normalizeImageUrl(imageUrl) : "",
    imageUrls: galleryImageUrls.length ? [...new Set(galleryImageUrls)] : imageUrl ? [normalizeImageUrl(imageUrl)] : [],
    galleryImageUrls: galleryImageUrls.length ? [...new Set(galleryImageUrls)] : [],
    link: card.action?.URL || SELLER_URL,
    price,
    bidCount,
    timeLeft,
    quantity,
    location,
    endTime,
    isAuction,
    rawOrder: position,
  };
}

function normalizeImageUrl(url) {
  return url
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/[>,"']+$/g, "")
    .replace(/s-l\d+\./, "s-l1600.");
}

function extractItemImages(html, fallbackImageUrl = "") {
  const seoStart = html.indexOf("<!-- SEO METADATA START -->");
  const slice = seoStart > 0 ? html.slice(0, seoStart) : html.slice(0, 25000);
  const rawMatches = [...slice.matchAll(/https:\\\/\\\/i\.ebayimg\.com\\\/images\\\/g\\\/[^"'\\s<]+?\/s-l\d+\.(?:jpg|jpeg|png|webp)|https:\/\/i\.ebayimg\.com\/images\/g\/[^"'\\s<]+?\/s-l\d+\.(?:jpg|jpeg|png|webp)/g)]
    .map((match) => normalizeImageUrl(match[0]));
  const unique = [...new Set(rawMatches)].filter((url) => url.includes("/images/g/")).slice(0, 12);

  if (fallbackImageUrl) {
    const normalizedFallback = normalizeImageUrl(fallbackImageUrl);
    return [normalizedFallback, ...unique.filter((url) => url !== normalizedFallback)];
  }

  return unique;
}

async function fetchPage(pageNumber) {
  const url = pageNumber > 1 ? `${SELLER_URL}?_pgn=${pageNumber}` : SELLER_URL;
  const response = await fetch(url, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      "accept-encoding": "gzip, deflate, br",
      "cache-control": "no-cache",
      "pragma": "no-cache",
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none",
      "sec-fetch-user": "?1",
      "upgrade-insecure-requests": "1",
    },
  });

  if (!response.ok) {
    throw new Error(`eBay request failed with ${response.status} on page ${pageNumber}.`);
  }

  const html = await response.text();

  // Detect eBay's bot/security-measure page
  if (html.length < 100000 && (html.includes("Security Measure") || html.includes("robot") || !html.includes("LISTINGS_MODULE"))) {
    throw new Error(`eBay returned a bot-detection page for page ${pageNumber}. Will retry later.`);
  }

  return html;
}

async function fetchListings() {
  const now = Date.now();

  // Serve fresh cache if still valid
  if (cache.data && cache.expiresAt > now) {
    return cache.data;
  }

  // Don't hammer eBay while we know it's blocking us
  if (cache.retryAfter > now) {
    if (cache.staleData) {
      console.log("[cache] Blocked by eBay — serving stale data.");
      return cache.staleData;
    }
    throw new Error("eBay is temporarily blocking requests. Please try again in a few minutes.");
  }

  let firstPageHtml;
  try {
    firstPageHtml = await fetchPage(1);
  } catch (error) {
    // eBay blocked us — back off for 3 minutes, serve stale data if we have it
    cache.retryAfter = now + 3 * 60 * 1000;
    console.error("[eBay] Page 1 fetch failed:", error.message);
    if (cache.staleData) {
      console.log("[cache] Serving stale data after page-1 failure.");
      return cache.staleData;
    }
    throw error;
  }

  const totalPages = getPageCount(firstPageHtml);
  const pageHtml = [firstPageHtml];

  if (totalPages > 1) {
    // Use allSettled so one bad page doesn't kill the whole request
    const results = await Promise.allSettled(
      Array.from({ length: totalPages - 1 }, (_, index) => fetchPage(index + 2)),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        pageHtml.push(result.value);
      } else {
        console.warn(`[eBay] Page ${index + 2} skipped:`, result.reason?.message);
      }
    });
  }

  const listings = [];
  const seen = new Set();

  pageHtml.forEach((html, pageIndex) => {
    try {
      const module = extractModule(html, "LISTINGS_MODULE");
      const cards = module.containers?.[0]?.cards || [];

      cards.forEach((card, cardIndex) => {
        const listing = buildListing(card, pageIndex * 1000 + cardIndex);

        if (!listing.id || seen.has(listing.id)) {
          return;
        }

        seen.add(listing.id);
        listings.push(listing);
      });
    } catch (error) {
      console.warn(`[parse] Page ${pageIndex + 1} skipped:`, error.message);
    }
  });

  const fastMovers = listings
    .filter((listing) => listing.isAuction && listing.endTime)
    .sort((left, right) => new Date(left.endTime) - new Date(right.endTime))
    .slice(0, 3);

  const data = {
    updatedAt: new Date().toISOString(),
    sellerUrl: SELLER_URL,
    fastMovers,
    listings,
  };

  cache = {
    data,
    staleData: data,    // keep this as the new "last good" snapshot
    expiresAt: now + CACHE_TTL_MS,
    retryAfter: 0,
  };

  return data;
}

async function fetchItemImages(listingId, itemUrl, fallbackImageUrl = "") {
  const cached = itemImageCache.get(listingId);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.images;
  }

  const response = await fetch(itemUrl, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
  });

  if (!response.ok) {
    throw new Error(`eBay item request failed with ${response.status} for ${listingId}.`);
  }

  const html = await response.text();
  const images = extractItemImages(html, fallbackImageUrl).slice(0, 12);

  itemImageCache.set(listingId, {
    images,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });

  return images;
}

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/listings", async (request, response) => {
  try {
    const data = await fetchListings();
    response.json(data);
  } catch (error) {
    console.error("[/api/listings] Error:", error.message);
    response.status(500).json({
      error: "Unable to load live eBay listings right now.",
      details: error.message,
    });
  }
});

app.get("/api/item-images/:listingId", async (request, response) => {
  try {
    const data = await fetchListings();
    const listing = data.listings.find((entry) => entry.id === request.params.listingId);

    if (!listing) {
      response.status(404).json({ error: "Listing not found." });
      return;
    }

    const images = await fetchItemImages(listing.id, listing.link, listing.imageUrl);
    response.json({
      id: listing.id,
      images,
    });
  } catch (error) {
    response.status(500).json({
      error: "Unable to load listing images right now.",
      details: error.message,
    });
  }
});

app.listen(PORT, () => {
  console.log(`Mable Toys site is running at http://localhost:${PORT}`);
});
