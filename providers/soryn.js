const BASE_URL = "https://tv.imgcdn.kim/newtv/";
const TMDB_API = "https://api.themoviedb.org/3";
const TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
const A_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0 /OS.GatuNewTV v1.0";
const S_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
const REFERER = "https://net52.cc";
const Q_TIERS = [
    { label: "2160p", minWidth: 3840 },
    { label: "1080p", minWidth: 1920 },
    { label: "720p", minWidth: 1280 },
];
const PLTFRMS = [
    { ott: "nf", label: "Netflix" },
    { ott: "pv", label: "Prime Video" },
    { ott: "hs", label: "Disney+ Hotstar" },
];

function toQueryString(params) {
    return Object.keys(params)
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
        .join("&");
}

async function request(route, ott, params, extraHeaders) {
    try {
        const headers = {
            "x-requested-with": "NetmirrorNewTV v1.0",
            "User-Agent": A_UA,
            "Accept": "application/json",
        };
        if (ott) headers.ott = ott;
        if (extraHeaders) Object.assign(headers, extraHeaders);

        const query = params ? `?${toQueryString(params)}` : "";
        const response = await fetch(`${BASE_URL}${route}${query}`, { headers });
        if (!response.ok) return null;
        return await response.json();
    } catch (error) {
        return null;
    }
}

async function getUserToken() {
    const cached = globalThis.__mirrorTok;
    if (cached && cached.token && Date.now() - cached.at < 30 * 60 * 1000) return cached.token;

    const data = await request("otp.php", null, null, { otp: atob("MTExMTEx") });
    if (data && data.status === "ok" && data.usertoken) {
        const token = String(data.usertoken);
        globalThis.__mirrorTok = { token, at: Date.now() };
        return token;
    }
    return "";
}

function hasValidStreamToken(link) {
    const match = /[?&]in=([^&#]*)/.exec(String(link || ""));
    if (!match || !match[1]) return false;
    return !match[1].toLowerCase().startsWith("unknown");
}

function normalizeTitle(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

async function fetchTmdbInfo(tmdbId, mediaType) {
    try {
        const isMovie = mediaType === "movie";
        const response = await fetch(
            `${TMDB_API}/${isMovie ? "movie" : "tv"}/${tmdbId}?api_key=${encodeURIComponent(TMDB_KEY)}`
        );
        if (!response.ok) return null;

        const data = await response.json();
        const title = isMovie ? data.title : data.name;
        const originalTitle = isMovie ? data.original_title : data.original_name;

        const titles = [];
        if (title) titles.push(title);
        if (originalTitle && originalTitle !== title) titles.push(originalTitle);

        return {
            titles,
            year: parseInt(String(data.release_date || data.first_air_date || "").slice(0, 4), 10) || null,
        };
    } catch (error) {
        return null;
    }
}

function isYearMatch(post, expectedYear) {
    if (!expectedYear) return true;
    const postYear = parseInt(String(post.year || ""), 10);
    if (!postYear) return true;
    return Math.abs(postYear - expectedYear) <= 1;
}

function scoreTitleMatch(candidateTitle, expectedTitle) {
    if (candidateTitle === expectedTitle) return 2;
    if (candidateTitle.startsWith(expectedTitle) || expectedTitle.startsWith(candidateTitle)) return 1;
    return 0;
}

async function findTitle(ott, info, mediaType) {
    const expectedType = mediaType === "movie" ? "m" : "t";
    const seenIds = new Set();
    const candidates = [];

    for (const title of info.titles) {
        const data = await request("search.php", ott, { s: title });
        const results = data && Array.isArray(data.searchResult) ? data.searchResult : [];
        const expectedTitle = normalizeTitle(title);

        for (const result of results) {
            if (!result || !result.id || seenIds.has(result.id)) continue;
            seenIds.add(result.id);

            const score = scoreTitleMatch(normalizeTitle(result.t), expectedTitle);
            if (score > 0) candidates.push({ id: String(result.id), score });
        }

        if (candidates.some((candidate) => candidate.score === 2)) break;
    }

    candidates.sort((a, b) => b.score - a.score);

    for (const candidate of candidates.slice(0, 3)) {
        const post = await request("post.php", ott, { id: candidate.id });
        if (!post || post.type !== expectedType) continue;
        if (!isYearMatch(post, info.year)) continue;
        return { id: String(post.main_id || candidate.id), post };
    }
    return null;
}

function parseSeasonNumber(label, index) {
    const match = /(\d+)/.exec(String(label || "").replace(/\(\s*\d+\s*EP\s*\)/i, ""));
    return match ? parseInt(match[1], 10) : index + 1;
}

async function findEpisodeId(ott, post, season, episode) {
    const seasons = Array.isArray(post.season) ? post.season : [];
    const targetSeason = seasons.find((item, index) => parseSeasonNumber(item.s, index) === Number(season));
    if (!targetSeason || !targetSeason.id) return null;

    for (let page = 1; page <= 12; page++) {
        const data = await request("episodes.php", ott, { id: targetSeason.id, page: String(page) });
        if (!data) return null;

        const episodes = Array.isArray(data.episodes) ? data.episodes : [];
        const match = episodes.find(
            (item) => item && item.id && parseInt(String(item.ep), 10) === Number(episode)
        );
        if (match) return String(match.id);

        if (!(Number(data.nextPageShow) === 1 && Number(data.nextPage) > page)) break;
    }
    return null;
}

async function fetchPlaylist(url, headers) {
    try {
        const response = await fetch(url, { headers });
        if (!response.ok) return "";
        return await response.text();
    } catch (error) {
        return "";
    }
}

function resolveVariantUrl(uri, masterUrl) {
    try {
        const master = new URL(masterUrl);
        const resolved = new URL(uri, master);
        if (!resolved.search) resolved.search = master.search;
        return resolved.href;
    } catch (error) {
        return "";
    }
}

function getQualityRank(quality) {
    return { "2160p": 3, "1080p": 2, "720p": 1 }[quality] || 0;
}

function getSortTag(quality) {
    const inverted = 3 - getQualityRank(quality);
    return inverted
        .toString(2)
        .padStart(20, "0")
        .split("")
        .map((bit) => (bit === "1" ? "\uFEFF" : "\u200B"))
        .join("");
}

function getQualityLabel(width) {
    const tier = Q_TIERS.find((item) => width >= item.minWidth);
    return tier ? tier.label : null;
}

function parseVariants(playlist, masterUrl) {
    const lines = playlist.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const variants = [];

    for (let i = 0; i < lines.length - 1; i++) {
        if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;

        const uri = lines[i + 1];
        if (uri.startsWith("#")) continue;

        const url = resolveVariantUrl(uri, masterUrl);
        if (!url) continue;

        const resolution = /RESOLUTION=(\d+)x\d+/i.exec(lines[i]);
        const bandwidth = /[:,]BANDWIDTH=(\d+)/i.exec(lines[i]);
        variants.push({
            url,
            width: resolution ? parseInt(resolution[1], 10) : 0,
            bandwidth: bandwidth ? parseInt(bandwidth[1], 10) : 0,
        });
    }

    return variants.sort((a, b) => b.width - a.width || b.bandwidth - a.bandwidth);
}

async function getCatalogStreams(catalog, info, token, mediaType, season, episode) {
    try {
        const found = await findTitle(catalog.ott, info, mediaType);
        if (!found) return [];

        const isMovie = mediaType === "movie";
        const contentId = isMovie ? found.id : await findEpisodeId(catalog.ott, found.post, season, episode);
        if (!contentId) return [];

        const player = await request("player.php", catalog.ott, { id: contentId }, { usertoken: token });
        if (!player || player.status === "otp" || !hasValidStreamToken(player.video_link)) return [];

        const baseTitle = String(player.title || found.post.title || info.titles[0] || "").trim();
        const episodeSuffix = isMovie ? "" : ` S${season}E${episode}`;
        const masterUrl = String(player.video_link);
        const streamHeaders = {
            "Referer": String(player.referer || REFERER),
            "User-Agent": S_UA,
        };

        const createStream = (url, quality) => {
            const sortTag = getSortTag(quality);
            return {
                name: `${sortTag}NetMirror • ${catalog.label}`,
                title: `${sortTag}${baseTitle}${episodeSuffix}`,
                url,
                quality,
                type: "hls",
                headers: streamHeaders,
            };
        };

        const playlist = await fetchPlaylist(masterUrl, streamHeaders);
        const variants = parseVariants(playlist, masterUrl);
        const seenQualities = new Set();
        const streams = [];

        for (const variant of variants) {
            const quality = getQualityLabel(variant.width);
            if (!quality || seenQualities.has(quality)) continue;
            seenQualities.add(quality);
            streams.push(createStream(variant.url, quality));
        }

        streams.push(createStream(masterUrl, "Auto"));
        return streams;
    } catch (error) {
        return [];
    }
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (!/^\d+$/.test(String(tmdbId))) return [];
        if (mediaType !== "movie" && (season == null || episode == null)) return [];

        const token = await getUserToken();
        if (!token) return [];

        const info = await fetchTmdbInfo(tmdbId, mediaType);
        if (!info || !info.titles.length) return [];

        const results = await Promise.all(
            PLTFRMS.map((catalog) => getCatalogStreams(catalog, info, token, mediaType, season, episode))
        );

        const seenUrls = new Set();
        const streams = [];
        for (const stream of results.flat()) {
            if (seenUrls.has(stream.url)) continue;
            seenUrls.add(stream.url);
            streams.push(stream);
        }
        return streams.sort((a, b) => getQualityRank(b.quality) - getQualityRank(a.quality));
    } catch (error) {
        return [];
    }
}

module.exports = { getStreams };