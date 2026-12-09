const CITY_CENTER = [-22.9132, -43.2075];
const CITY_BOUNDS = [[-23.09, -43.81], [-22.72, -43.07]];
const STREET_SEARCH = "https://pgeo3.rio.rj.gov.br/arcgis/rest/services/CadLog/Trechos_Logradouros/MapServer/0/query";
const STREET_WORDS = new Set(["R", "RUA", "AV", "AVENIDA", "TV", "TRAVESSA", "PRACA", "LARGO", "DO", "DA", "DE", "DAS", "DOS"]);
const placePanel = $("#photo-place");
const placeAddress = $("#place-address");
const placeResults = $("#place-results");
const placeSearchMessage = $("#place-search-message");
const placeSelected = $("#place-selected");
const findPlace = $("#find-place");
const clearPlace = $("#clear-place");
const sendWithPlace = $("#place-send-label");
const useCurrentPlace = $("#use-current-place");
const placeMapWrap = $("#place-map-wrap");
const openPhotoMap = $("#open-photo-map");
let mapPinIcon;
let leafletLoading;
const MAX_SEARCHES = 15; // per staged photo: each one is a click, but keep a ceiling on calls to Data.Rio
let searchesLeft = MAX_SEARCHES;

/** Leaflet (~150 KB) and OSM tiles load only when someone opens a map, never on page load. */
function loadLeaflet() {
  leafletLoading ??= new Promise((resolve, reject) => {
    const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/vendor/leaflet/leaflet.css" });
    const js = Object.assign(document.createElement("script"), { src: "/vendor/leaflet/leaflet.js" });
    js.onload = () => {
      mapPinIcon = L.divIcon({ className: "river-pin", iconSize: [30, 30], iconAnchor: [15, 29], popupAnchor: [0, -28] });
      resolve();
    };
    js.onerror = () => {
      leafletLoading = undefined;
      reject(new Error("Leaflet não carregou"));
    };
    document.head.append(css, js);
  });
  return leafletLoading;
}
let pendingPhoto;
let pendingLocation;
let thumbnailURL;
let placeMap;
let placeMarker;
let searchRequest;
let currentPlaceRequest;
let galleryMap;
let galleryMarkers;
const mapPhotos = new Map();
let mappedPhotoId;

function makeRioMap(element, zoom) {
  const map = L.map(element, {
    scrollWheelZoom: false, zoomAnimation: false, maxBounds: CITY_BOUNDS, maxBoundsViscosity: 1,
  }).setView(CITY_CENTER, zoom);
  map.attributionControl.setPrefix(false);
  const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const tiles = local ? "https://tiles.stadiamaps.com/tiles/osm_bright/{z}/{x}/{y}.png" : "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const osm = '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const attribution = local
    ? '© <a href="https://stadiamaps.com/">Stadia Maps</a> · <a href="https://openmaptiles.org/">OpenMapTiles</a> · ' + osm
    : "© " + osm;
  L.tileLayer(tiles, {
    maxZoom: 19,
    attribution,
  }).addTo(map);
  return map;
}

function showSearchResults(results = []) {
  const items = results.map((location) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = location.address;
    button.addEventListener("click", () => {
      placeAddress.value = location.address;
      markLocation(location);
      placeMap.setView([location.lat, location.lng], 16);
      showSearchResults();
      placeSearchMessage.textContent = "";
      clearPlace.focus({ preventScroll: true });
    });
    item.append(button);
    return item;
  });
  placeResults.replaceChildren(...items);
  placeResults.hidden = items.length === 0;
}

function markLocation(location) {
  const point = [location.lat, location.lng];
  if (!L.latLngBounds(CITY_BOUNDS).contains(point)) {
    placeSearchMessage.textContent = "Marca um ponto dentro do Rio.";
    return;
  }
  pendingLocation = location;
  cancelCurrentPlace();
  placeMapWrap.classList.add("has-pin");
  if (placeMarker) placeMarker.setLatLng(point);
  else placeMarker = L.marker(point, { icon: mapPinIcon, keyboard: false, interactive: false }).addTo(placeMap);
  placeSelected.textContent = location.address || "Ponto marcado no mapa";
  placeSelected.hidden = false;
  clearPlace.hidden = false;
  updatePlaceAction();
}

function removePin() {
  pendingLocation = null;
  placeMapWrap.classList.remove("has-pin");
  if (placeMarker) {
    placeMarker.remove();
    placeMarker = null;
  }
  placeSelected.hidden = true;
  clearPlace.hidden = true;
  updatePlaceAction();
}

function updatePlaceAction() {
  sendWithPlace.textContent = pendingLocation || placeAddress.value.trim()
    ? "Enviar foto"
    : "Enviar sem localização";
}

function cancelSearch() {
  searchRequest?.abort();
  searchRequest = undefined;
  findPlace.disabled = false;
  showSearchResults();
  placeSearchMessage.textContent = "";
}

function cancelCurrentPlace() {
  currentPlaceRequest = undefined;
  useCurrentPlace.disabled = false;
}

function locateCurrentPlace() {
  if (!navigator.geolocation) {
    placeSearchMessage.textContent = "Esse navegador não passa a localização. Marca direto no mapa.";
    return;
  }
  if (!placeMap) {
    placeSearchMessage.textContent = "O mapa ainda está carregando. Tenta de novo em um instante.";
    return;
  }
  cancelSearch();
  const token = Symbol();
  currentPlaceRequest = token;
  useCurrentPlace.disabled = true;
  placeSearchMessage.textContent = "Buscando sua localização…";
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (currentPlaceRequest !== token) return;
    cancelCurrentPlace();
    const position = [coords.latitude, coords.longitude];
    if (!L.latLngBounds(CITY_BOUNDS).contains(position)) {
      placeSearchMessage.textContent = "Você não está no Rio agora. Marca no mapa onde a foto foi tirada.";
      return;
    }
    placeSearchMessage.textContent = "";
    markLocation({ lat: position[0], lng: position[1] });
    placeMap.setView(position, 16);
  }, () => {
    if (currentPlaceRequest !== token) return;
    cancelCurrentPlace();
    placeSearchMessage.textContent = "Não deu pra acessar a localização. Busca o endereço ou marca no mapa.";
  }, { timeout: 8000, maximumAge: 60000 });
}

function closePlacePanel() {
  cancelSearch();
  cancelCurrentPlace();
  placeAddress.value = "";
  removePin();
  pendingPhoto = null;
  if (placePanel.open) placePanel.close();
  $("#place-photo").removeAttribute("src");
  if (thumbnailURL) URL.revokeObjectURL(thumbnailURL);
  thumbnailURL = undefined;
}

function stagePhoto(file) {
  if (!file || uploading) return;
  if (!/^image\//.test(file.type)) {
    upload(file);
    fileInput.value = "";
    return;
  }
  closePlacePanel();
  pendingPhoto = file;
  thumbnailURL = URL.createObjectURL(file);
  $("#place-photo").src = thumbnailURL;
  searchesLeft = MAX_SEARCHES;
  placePanel.showModal();
  $("#place-title").focus({ preventScroll: true });
  loadLeaflet().then(() => {
    if (!placePanel.open) return;
    if (!placeMap) {
      placeMap = makeRioMap($("#place-map"), 12);
      placeMap.on("click", ({ latlng }) => {
        cancelSearch();
        markLocation({ ...latlng });
      });
    }
    placeMap.invalidateSize();
    placeMap.setView(CITY_CENTER, 12);
  }).catch(() => {
    placeSearchMessage.textContent = "O mapa não carregou, mas dá pra enviar a foto assim mesmo.";
  });
}

async function searchAddress() {
  const text = placeAddress.value.trim();
  const words = streetWords(text);
  const house = words.length > 2 && /^\d{1,6}$/.test(words.at(-1)) ? Number(words.pop()) : null;
  const terms = words.filter((word) => !STREET_WORDS.has(word) && (word.length >= 3 || /^\d+$/.test(word))).slice(0, 6);
  if (!terms.length) {
    placeSearchMessage.textContent = "Digita o nome da rua pra buscar.";
    placeAddress.focus();
    return;
  }
  if (!placeMap) {
    placeSearchMessage.textContent = "O mapa ainda está carregando. Tenta de novo em um instante.";
    return;
  }
  if (searchesLeft <= 0) {
    placeSearchMessage.textContent = "Muitas buscas seguidas. Marca o ponto direto no mapa.";
    return;
  }
  searchesLeft--;
  cancelSearch();
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 7000);
  searchRequest = request;
  findPlace.disabled = true;
  placeSearchMessage.textContent = "Buscando endereços no Rio…";
  const url = new URL(STREET_SEARCH);
  // Search official street segments even when the address is typed without accents or connecting words.
  const where = terms.map((word) => `UPPER(completo) LIKE '%${word.replace(/[AEIOUC]/g, "_")}%'`).join(" AND ");
  url.search = new URLSearchParams({
    where, f: "json", outSR: "4326", geometryPrecision: "5", resultRecordCount: "40",
    outFields: "cl,completo,bairro,np_ini_par,np_fin_par,np_ini_imp,np_fin_imp",
  });
  try {
    const response = await fetch(url, { signal: request.signal });
    if (!response.ok) throw new Error("Busca indisponível");
    const data = await response.json();
    if (searchRequest !== request) return;
    if (!Array.isArray(data.features)) throw new Error("Busca indisponível");
    const results = streetResults(data.features, house, terms);
    showSearchResults(results);
    placeSearchMessage.textContent = results.length
      ? "Escolhe um trecho da rua. Você pode ajustar o ponto no mapa."
      : "Endereço não encontrado. Você pode marcar direto no mapa.";
  } catch {
    if (searchRequest === request) {
      placeSearchMessage.textContent = "A busca não respondeu. Você pode marcar direto no mapa.";
    }
  } finally {
    clearTimeout(timeout);
    if (searchRequest === request) {
      searchRequest = undefined;
      findPlace.disabled = false;
    }
  }
}

function streetWords(text) {
  return text.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[A-Z0-9]+/g) || [];
}

function streetResults(features, house, terms) {
  const matches = new Map();
  for (const { geometry, attributes } of features) {
    const path = geometry?.paths?.[0];
    if (!path?.length || !attributes?.completo) continue;
    const center = (path.length - 1) / 2;
    const [lngA, latA] = path[Math.floor(center)];
    const [lngB, latB] = path[Math.ceil(center)];
    const centerPoint = { lat: (latA + latB) / 2, lng: (lngA + lngB) / 2 };
    if (!L.latLngBounds(CITY_BOUNDS).contains(centerPoint)) continue;
    const parity = house % 2 ? "imp" : "par";
    const start = attributes["np_ini_" + parity];
    const end = attributes["np_fin_" + parity];
    const hasNumber = house > 0 && start > 0 && end > 0 && house >= Math.min(start, end) && house <= Math.max(start, end);
    const key = [attributes.cl, attributes.bairro].join("/");
    if (matches.has(key) && (!hasNumber || matches.get(key).hasNumber)) continue;
    const street = attributes.completo + (hasNumber ? `, ${house}` : "");
    const address = [street, attributes.bairro].filter(Boolean).join(" · ");
    const words = streetWords(attributes.completo);
    matches.set(key, { ...centerPoint, address, hasNumber, exact: terms.every((term) => words.includes(term)) });
  }
  return [...matches.values()]
    .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(b.hasNumber) - Number(a.hasNumber))
    .slice(0, 5);
}

function hasMapPoint(photo) {
  return Number.isFinite(photo?.location?.lat) && Number.isFinite(photo?.location?.lng);
}

function drawGalleryPins() {
  if (!galleryMap) return;
  const opened = galleryMarkers.getLayers().find((marker) => marker.isPopupOpen())?.photoId;
  galleryMarkers.clearLayers();
  const points = [];
  for (const photo of mapPhotos.values()) {
    const { lat, lng, address } = photo.location;
    const label = address || "Ponto marcado no mapa";
    const content = document.createElement("div");
    const title = document.createElement("p");
    title.textContent = label;
    const img = document.createElement("img");
    img.alt = "Foto original";
    img.loading = "lazy";
    img.src = `/img/o/${encodeURIComponent(photo.id)}`;
    const button = document.createElement("button");
    button.className = "pill lime";
    button.type = "button";
    button.textContent = "Ver antes e depois";
    button.addEventListener("click", () => {
      if (showPhotoComparison(photo)) {
        photoResult.addEventListener("close", () => button.focus({ preventScroll: true }), { once: true });
      }
    });
    content.append(title, img);
    const credit = photoCredit(photo);
    if (credit) content.append(credit);
    content.append(button);
    const marker = L.marker([lat, lng], { icon: mapPinIcon, title: label, alt: label }).bindPopup(content);
    marker.photoId = photo.id;
    marker.addTo(galleryMarkers);
    if (photo.id === opened) marker.openPopup();
    points.push([lat, lng]);
  }
  if (!opened && points.length) galleryMap.fitBounds(points, { padding: [36, 36], maxZoom: 14, animate: false });
}

function updateGalleryMap(photos) {
  for (const photo of photos) {
    if (hasMapPoint(photo)) mapPhotos.set(photo.id, photo);
  }
  $("#gallery-map-count").textContent = mapPhotos.size === 0
    ? "As fotos com ponto marcado aparecem aqui quando ficam prontas."
    : mapPhotos.size === 1 ? "1 foto no mapa." : `${mapPhotos.size} fotos no mapa.`;
  drawGalleryPins();
}

async function showGalleryMap() {
  if (galleryMap) return;
  const button = $("#show-gallery-map");
  button.disabled = true;
  try {
    await loadLeaflet();
  } catch {
    button.disabled = false;
    $("#gallery-map-count").textContent = "O mapa não carregou. Tenta de novo.";
    return;
  }
  if (galleryMap) return;
  button.hidden = true;
  $("#gallery-map").hidden = false;
  galleryMap = makeRioMap($("#gallery-map"), 11);
  galleryMarkers = L.layerGroup().addTo(galleryMap);
  drawGalleryPins();
  fetch("/api/map")
    .then((response) => {
      if (!response.ok) throw new Error("Mapa indisponível");
      return response.json();
    })
    .then(({ photos }) => updateGalleryMap(photos))
    .catch(() => {
      if (!mapPhotos.size) $("#gallery-map-count").textContent = "O mapa não carregou as fotos. Tenta recarregar a página.";
    });
}

$("#up").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!pendingPhoto || uploading) return;
  const photo = pendingPhoto;
  const address = placeAddress.value.trim();
  const location = pendingLocation || (address ? { address } : null);
  closePlacePanel();
  upload(photo, location);
  $("#upload-progress").scrollIntoView({ block: "center" });
});
function cancelStagedPhoto() {
  closePlacePanel();
  fileInput.value = "";
  fileInput.focus({ preventScroll: true });
  if (readyPhoto && !trackedPhoto.seen) showPhotoResult();
}
$("#cancel-place").addEventListener("click", cancelStagedPhoto);
$("#close-place").addEventListener("click", cancelStagedPhoto);
placePanel.addEventListener("cancel", (event) => {
  event.preventDefault();
  cancelStagedPhoto();
});
$("#pin-map-center").addEventListener("click", () => {
  if (!placeMap) return;
  cancelSearch();
  markLocation({ ...placeMap.getCenter() });
});
$("#recenter-place-map").addEventListener("click", () => {
  if (pendingLocation) placeMap.panTo([pendingLocation.lat, pendingLocation.lng], { animate: false });
  else placeMap.setView(CITY_CENTER, 12);
});
useCurrentPlace.addEventListener("click", locateCurrentPlace);
clearPlace.addEventListener("click", () => {
  cancelCurrentPlace();
  placeAddress.value = "";
  removePin();
  placeAddress.focus({ preventScroll: true });
});
findPlace.addEventListener("click", () => {
  cancelCurrentPlace();
  searchAddress();
});
placeAddress.addEventListener("input", () => {
  cancelSearch();
  cancelCurrentPlace();
  if (pendingLocation?.address) removePin();
  updatePlaceAction();
});
placeAddress.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  cancelCurrentPlace();
  searchAddress();
});
document.addEventListener("photo-ready", ({ detail }) => {
  mappedPhotoId = detail?.id;
  openPhotoMap.hidden = !hasMapPoint(detail);
  if (!openPhotoMap.hidden) updateGalleryMap([detail]);
});
openPhotoMap.addEventListener("click", async () => {
  await showGalleryMap();
  const marker = galleryMarkers?.getLayers().find((entry) => entry.photoId === mappedPhotoId);
  if (marker) {
    galleryMap.setView(marker.getLatLng(), 15);
    marker.openPopup();
  }
});
$("#show-gallery-map").addEventListener("click", showGalleryMap);
