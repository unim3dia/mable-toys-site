const fastMoversRoot = document.getElementById("fast-movers");
const listingsRoot = document.getElementById("listings");
const updatedAtNode = document.getElementById("updated-at");
const cardTemplate = document.getElementById("listing-card-template");
const searchInput = document.getElementById("listing-search");
const filterChipsRoot = document.getElementById("filter-chips");
const clearFiltersButton = document.getElementById("clear-filters");
const resultsSummary = document.getElementById("results-summary");
const fastMoversNote = document.getElementById("fast-movers-note");
const heroTitle = document.getElementById("hero-title");

const COLLECTION_FILTERS = [
  { label: "Hasbro", terms: ["hasbro"] },
  { label: "Mattel", terms: ["mattel"] },
  { label: "Grapplers & Gimmicks", terms: ["grapplers and gimmicks", "grapplers & gimmicks", "hasttel"] },
  { label: "Title Run Toys", terms: ["title run toys", "trt"] },
  { label: "VHS", terms: ["vhs", "coliseum video", "tape"] },
  { label: "Posters", terms: ["poster", "promo photo", "promo pic"] },
  { label: "Lots", terms: ["lot"] },
  { label: "WWE", terms: ["wwe"] },
  { label: "WWF", terms: ["wwf"] },
  { label: "WCW", terms: ["wcw", "galoob"] },
  { label: "AEW", terms: ["aew"] },
];

let allListings = [];
let activeFilter = null;

function formatUpdatedAt(value) {
  const date = new Date(value);

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatFastMoversNote(value) {
  const date = new Date(value);
  return `Ending soon as of ${new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)}.`;
}

function buildMetaPill(text, highlighted = false) {
  const span = document.createElement("span");
  span.className = highlighted ? "meta-pill highlight" : "meta-pill";
  span.textContent = text;
  return span;
}

function ensureHeroTitleMarkup() {
  if (!heroTitle) {
    return;
  }

  const colors = ["#ffe000", "#ff0099", "#00d4ff", "#ff8c00", "#aaff00", "#c060ff"];
  const chars = [...heroTitle.textContent];

  heroTitle.textContent = "";
  chars.forEach((character, index) => {
    const span = document.createElement("span");
    span.className = character === " " ? "hero-char space" : "hero-char";
    span.textContent = character === " " ? "\u00A0" : character;
    span.style.setProperty("--char-color", colors[index % colors.length]);
    heroTitle.append(span);
  });
}

function bounceLetter(target) {
  if (!target || !target.classList.contains("hero-char") || target.classList.contains("space")) {
    return;
  }

  target.classList.remove("is-bouncing");
  void target.offsetWidth;
  target.classList.add("is-bouncing");
}

function attachHeroInteractions() {
  if (!heroTitle) {
    return;
  }

  ensureHeroTitleMarkup();

  heroTitle.addEventListener("pointerover", (event) => {
    bounceLetter(event.target);
  });

  heroTitle.addEventListener("pointerdown", (event) => {
    bounceLetter(event.target);
  });
}

function renderCard(listing) {
  const fragment = cardTemplate.content.cloneNode(true);
  const card = fragment.querySelector(".listing-card");
  const link = fragment.querySelector(".card-link");
  const image = fragment.querySelector(".listing-image");
  const title = fragment.querySelector(".listing-title");
  const price = fragment.querySelector(".listing-price");
  const meta = fragment.querySelector(".listing-meta");

  link.href = listing.link;
  image.src = listing.imageUrl;
  image.alt = listing.title;

  image.addEventListener("error", () => { image.style.opacity = "0.25"; });
  image.addEventListener("load", () => { image.style.opacity = ""; });

  title.textContent = listing.title;
  price.textContent = listing.price || "See listing";

  if (listing.bidCount) {
    meta.append(buildMetaPill(listing.bidCount));
  }

  if (listing.timeLeft) {
    meta.append(buildMetaPill(listing.timeLeft, true));
  }

  if (!meta.children.length) {
    meta.remove();
  }

  return card;
}

function listingMatchesFilter(listing, filter) {
  if (!filter) {
    return true;
  }

  return filter.terms.some((term) => listing.searchText.includes(term));
}

function buildSearchText(listing) {
  return [
    listing.title,
    listing.price,
    listing.bidCount,
    listing.timeLeft,
    listing.quantity,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function getAvailableFilters(listings) {
  return COLLECTION_FILTERS.filter((filter) =>
    listings.some((listing) => listingMatchesFilter(listing, filter)),
  );
}

function updateFilterChips(filters) {
  filterChipsRoot.replaceChildren();

  filters.forEach((filter) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = activeFilter?.label === filter.label ? "filter-chip active" : "filter-chip";
    button.textContent = filter.label;
    button.addEventListener("click", () => {
      activeFilter = activeFilter?.label === filter.label ? null : filter;
      updateFilterChips(filters);
      renderFilteredListings();
    });
    filterChipsRoot.append(button);
  });
}

function renderFilteredListings() {
  const query = searchInput.value.trim().toLowerCase();
  const filteredListings = allListings.filter((listing) => {
    const matchesFilter = listingMatchesFilter(listing, activeFilter);
    const matchesQuery = !query || listing.searchText.includes(query);
    return matchesFilter && matchesQuery;
  });

  listingsRoot.replaceChildren();

  if (!filteredListings.length) {
    const empty = document.createElement("article");
    empty.className = "placeholder-card";
    empty.textContent = "No listings matched that search yet. Try a wrestler, brand, line, or VHS.";
    listingsRoot.append(empty);
  } else {
    filteredListings.forEach((listing) => {
      listingsRoot.append(renderCard(listing));
    });
  }

  const activeLabel = activeFilter ? ` in ${activeFilter.label}` : "";
  resultsSummary.textContent = `${filteredListings.length} listings showing${activeLabel}. Search by wrestler, collection line, brand, VHS, poster, or lot.`;
}

function renderListings(data) {
  fastMoversRoot.replaceChildren();
  listingsRoot.replaceChildren();

  allListings = data.listings.map((listing) => ({
    ...listing,
    searchText: buildSearchText(listing),
  }));

  if (!data.fastMovers.length) {
    const empty = document.createElement("article");
    empty.className = "placeholder-card";
    empty.textContent = "No active auctions are ending soon right now.";
    fastMoversRoot.append(empty);
  } else {
    data.fastMovers.forEach((listing) => {
      fastMoversRoot.append(renderCard(listing));
    });
  }

  updateFilterChips(getAvailableFilters(allListings));
  renderFilteredListings();
  const ageMs = Date.now() - new Date(data.updatedAt).getTime();
  const stale = ageMs > 20 * 60 * 1000;
  updatedAtNode.textContent = stale
    ? `Showing cached listings from ${formatUpdatedAt(data.updatedAt)} — live refresh unavailable.`
    : `Updated ${formatUpdatedAt(data.updatedAt)}.`;
  fastMoversNote.textContent = formatFastMoversNote(data.updatedAt);
}

function renderError(message) {
  fastMoversRoot.innerHTML = `<article class="placeholder-card">${message}</article>`;
  listingsRoot.innerHTML = `<article class="placeholder-card">${message}</article>`;
  updatedAtNode.textContent = "Live listings are temporarily unavailable.";
}

async function loadListings() {
  try {
    const response = await fetch("/api/listings");
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Request failed.");
    }

    renderListings(data);
  } catch (error) {
    renderError("Live eBay listings could not be loaded right now. Please try again soon.");
    console.error(error);
  }
}

searchInput.addEventListener("input", () => {
  renderFilteredListings();
});

clearFiltersButton.addEventListener("click", () => {
  searchInput.value = "";
  activeFilter = null;
  updateFilterChips(getAvailableFilters(allListings));
  renderFilteredListings();
});

// ─────────────────────────────────────────────────────────────────────────────

loadListings();
attachHeroInteractions();

window.setInterval(() => {
  loadListings();
}, 10 * 60 * 1000);
