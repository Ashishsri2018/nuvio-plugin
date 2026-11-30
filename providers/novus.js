const BASE_URL = "https://fli.cx";
const TMDB_URL = "https://api.themoviedb.org/3";
const TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
const HEADERS = {
    "User-Agent": USER_AGENT,
    "Origin": BASE_URL,
    "Referer": `${BASE_URL}/`
};
const SERVER_LABELS = {
    flicx: "Fli.cx",
    vega: "Vega",
    sirius: "Sirius",
    aldebaran: "Aldebaran",
    rigel: "Rigel",
    altair: "Altair",
    spica: "Spica",
    arcturus: "Arcturus"
};

async function fetchTextOrNull(url, headers) {
    try {
        const response = await fetch(url, headers ? { headers: headers } : {});
        if (!response.ok) return null;
        return await response.text();
    } catch (error) {
        return null;
    }
}

async function fetchJsonOrNull(url, headers) {
    const text = await fetchTextOrNull(url, headers);
    if (!text) return null;
    try { return JSON.parse(text); } catch (error) { return null; }
}

function normalizeServerId(rawName) {
    const name = String(rawName || "").trim().toLowerCase();
    const serverId = name === "fli.cx" ? "flicx" : name;
    return SERVER_LABELS[serverId] ? serverId : null;
}

function toAbsoluteUrl(path) {
    if (!path) return "";
    if (/^https?:\/\//i.test(path)) return path;
    return `${BASE_URL}${path.charAt(0) === "/" ? "" : "/"}${path}`;
}

function resolvePlaylistUrl(baseUrl, reference) {
    if (/^https?:\/\//i.test(reference)) return reference;
    if (reference.charAt(0) === "/") return `${/^(https?:\/\/[^\/]+)/i.exec(baseUrl)[1]}${reference}`;
    return `${baseUrl.replace(/[^\/]*(\?.*)?$/, "")}${reference}`;
}

function parseDeclaredHeight(text) {
    const value = String(text || "");
    if (/(?:^|[^a-z0-9])(2160[pi]?|4k|uhd)(?:[^a-z0-9]|$)/i.test(value)) return 2160;
    if (/(?:^|[^a-z0-9])(1440[pi]?|2k)(?:[^a-z0-9]|$)/i.test(value)) return 1440;
    if (/(?:^|[^0-9])1080[pi]?(?:[^0-9]|$)|(?:^|[^a-z0-9])fhd(?:[^a-z0-9]|$)/i.test(value)) return 1080;
    if (/(?:^|[^0-9])(720|480|360)[pi]?(?:[^0-9]|$)|(?:^|[^a-z0-9])(sd|dvdrip|cam)(?:[^a-z0-9]|$)/i.test(value)) return 480;
    return 0;
}

function toResolutionTier(width, height) {
    if (width >= 3800 || height >= 2000) return 2160;
    if (width >= 2500 || height >= 1400) return 1440;
    if (width >= 1900 || height >= 1000) return 1080;
    if (width >= 1200 || height >= 700) return 720;
    return 480;
}

function parsePlaylistVariants(playlistText, playlistUrl) {
    const lines = playlistText.split(/\r?\n/);
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.indexOf("#EXT-X-STREAM-INF") !== 0) continue;
        const resolutionMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
        const bandwidthMatch = /BANDWIDTH=(\d+)/i.exec(line);
        let uriIndex = i + 1;
        while (uriIndex < lines.length && (!lines[uriIndex].trim() || lines[uriIndex].trim().charAt(0) === "#")) uriIndex++;
        if (uriIndex >= lines.length || !resolutionMatch) continue;
        variants.push({
            height: toResolutionTier(parseInt(resolutionMatch[1], 10), parseInt(resolutionMatch[2], 10)),
            bandwidth: bandwidthMatch ? parseInt(bandwidthMatch[1], 10) : 0,
            url: resolvePlaylistUrl(playlistUrl, lines[uriIndex].trim())
        });
    }
    return variants;
}

function formatQuality(height) {
    return `${height}p`;
}

async function resolveImdbId(rawId, mediaType) {
    const id = String(rawId).trim();
    let tmdbId = id;
    let imdbId = "";
    if (/^tt\d+$/i.test(id)) {
        const findResult = await fetchJsonOrNull(`${TMDB_URL}/find/${id}?api_key=${encodeURIComponent(TMDB_KEY)}&external_source=imdb_id`);
        const matches = findResult && (mediaType === "tv" ? findResult.tv_results : findResult.movie_results);
        if (!matches || !matches[0] || !matches[0].id) return null;
        tmdbId = String(matches[0].id);
        imdbId = id;
    } else if (!/^\d+$/.test(id)) {
        return null;
    }
    const details = await fetchJsonOrNull(`${TMDB_URL}/${mediaType}/${tmdbId}?api_key=${encodeURIComponent(TMDB_KEY)}&language=en-US&append_to_response=external_ids`);
    if (!details) return null;
    imdbId = imdbId || String((details.external_ids && details.external_ids.imdb_id) || "").trim();
    return imdbId || null;
}

async function fetchSubtitles(imdbId, mediaType, seasonNumber, episodeNumber) {
    const url = mediaType === "tv"
        ? `${BASE_URL}/api/subtitles/${encodeURIComponent(imdbId)}/${seasonNumber}/${episodeNumber}`
        : `${BASE_URL}/api/subtitles/${encodeURIComponent(imdbId)}`;
    const data = await fetchJsonOrNull(url, HEADERS);
    if (!data || !Array.isArray(data.tracks)) return [];
    const countsByLanguage = {};
    const subtitles = [];
    data.tracks.forEach(function (track) {
        if (!track || !track.src || !track.language) return;
        const language = String(track.language).trim().toLowerCase();
        countsByLanguage[language] = (countsByLanguage[language] || 0) + 1;
        if (countsByLanguage[language] > 2) return;
        const nameParts = [language.toUpperCase()];
        if (track.sdh) nameParts.push("SDH");
        if (track.label) nameParts.push(String(track.label).trim());
        subtitles.push({ url: toAbsoluteUrl(track.src), language: language, name: nameParts.join(" \u00b7 "), headers: HEADERS });
    });
    return subtitles;
}

async function collectSourceVariants(source) {
    const serverId = normalizeServerId(source && source.name);
    if (!serverId || source.kind !== "hls" || !source.src || source.has === false) return [];
    const declaredHeight = parseDeclaredHeight(source.quality);
    if (declaredHeight > 0 && declaredHeight < 1080) return [];
    const playlistUrl = toAbsoluteUrl(source.src);
    const playlistText = await fetchTextOrNull(playlistUrl, HEADERS);
    if (!playlistText || playlistText.indexOf("#EXTM3U") < 0) return [];

    const variants = parsePlaylistVariants(playlistText, playlistUrl);
    if (!variants.length) {
        return declaredHeight >= 1080 ? [{ serverId: serverId, url: playlistUrl, height: declaredHeight, bandwidth: 0 }] : [];
    }

    const bestByHeight = {};
    variants.forEach(function (variant) {
        if (variant.height < 1080) return;
        if (!bestByHeight[variant.height] || variant.bandwidth > bestByHeight[variant.height].bandwidth) bestByHeight[variant.height] = variant;
    });
    return Object.keys(bestByHeight).map(function (height) {
        return { serverId: serverId, url: bestByHeight[height].url, height: Number(height), bandwidth: bestByHeight[height].bandwidth };
    });
}

function buildSortPrefix(rank) {
    let binary = Math.max(0, rank).toString(2);
    while (binary.length < 20) binary = `0${binary}`;
    return binary.split("").map(function (bit) { return bit === "1" ? "\uFEFF" : "\u200B"; }).join("");
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (mediaType !== "tv" && mediaType !== "movie") return [];
        if (tmdbId == null || String(tmdbId).trim() === "") return [];
        if (mediaType === "tv" && (season == null || episode == null)) return [];

        const imdbId = await resolveImdbId(tmdbId, mediaType);
        if (!imdbId) return [];

        const seasonNumber = mediaType === "tv" ? Number(season) || 1 : null;
        const episodeNumber = mediaType === "tv" ? Number(episode) || 1 : null;
        const sourcesUrl = mediaType === "tv"
            ? `${BASE_URL}/api/sources/${encodeURIComponent(imdbId)}?s=${seasonNumber}&e=${episodeNumber}`
            : `${BASE_URL}/api/sources/${encodeURIComponent(imdbId)}`;

        const results = await Promise.all([
            fetchJsonOrNull(sourcesUrl, HEADERS),
            fetchSubtitles(imdbId, mediaType, seasonNumber, episodeNumber)
        ]);
        const payload = results[0];
        const subtitles = results[1];
        const sources = payload && Array.isArray(payload.sources)
            ? payload.sources.filter(function (source) { return normalizeServerId(source && source.name); })
            : [];
        if (!sources.length) return [];

        const variantGroups = await Promise.all(sources.map(function (source) {
            return collectSourceVariants(source).catch(function () { return []; });
        }));
        const allVariants = [].concat.apply([], variantGroups);

        const bestByServerAndHeight = {};
        allVariants.forEach(function (variant) {
            const groupKey = `${variant.serverId}|${variant.height}`;
            const current = bestByServerAndHeight[groupKey];
            if (!current || variant.bandwidth > current.bandwidth) bestByServerAndHeight[groupKey] = variant;
        });

        const serverIds = Object.keys(SERVER_LABELS);
        const seenUrls = {};
        const sortedVariants = Object.keys(bestByServerAndHeight)
            .map(function (groupKey) { return bestByServerAndHeight[groupKey]; })
            .filter(function (variant) { return seenUrls[variant.url] ? false : (seenUrls[variant.url] = true); })
            .sort(function (a, b) {
                return b.height - a.height
                    || b.bandwidth - a.bandwidth
                    || serverIds.indexOf(a.serverId) - serverIds.indexOf(b.serverId);
            });

        return sortedVariants.map(function (variant, index) {
            const quality = formatQuality(variant.height);
            const labelParts = ["Fli"];
            if (variant.serverId !== "flicx") labelParts.push(SERVER_LABELS[variant.serverId]);
            labelParts.push(quality);
            const label = `${buildSortPrefix(index)}${labelParts.join(" \u2022 ")}`;
            const stream = {
                name: label,
                title: label,
                url: variant.url,
                quality: quality,
                headers: HEADERS
            };
            if (subtitles.length) stream.subtitles = subtitles;
            return stream;
        });
    } catch (error) {
        return [];
    }
}

module.exports = { getStreams: getStreams };