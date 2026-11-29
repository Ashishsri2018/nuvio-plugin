const BASE_URL = "https://cno.to";
const TMDB_API = "https://api.themoviedb.org/3";
const TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
const HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": BASE_URL + "/",
    "Accept": "*/*",
    "Sec-Fetch-Site": "same-origin"
};

async function fetchText(url, headers) {
    try {
        const response = await fetch(url, { headers });
        return response.ok ? { body: await response.text(), finalUrl: response.url || url } : null;
    } catch (error) {
        return null;
    }
}

async function fetchJson(url, headers) {
    try {
        const result = await fetchText(url, headers);
        return result && JSON.parse(result.body);
    } catch (error) {
        return null;
    }
}

async function fetchTmdbMetadata(tmdbId, mediaType) {
    const url = TMDB_API + "/" + mediaType + "/" + tmdbId + "?api_key=" + TMDB_KEY;
    const payload = await fetchJson(url, { "User-Agent": USER_AGENT });
    if (!payload || !payload.id) return null;
    return {
        title: payload.title || payload.name || "",
        year: parseInt((payload.release_date || payload.first_air_date || "").slice(0, 4), 10) || 0
    };
}

const normalizeTitle = title =>
    String(title || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

function matchesExpectedMedia(siteEntry, tmdbMetadata, tmdbId) {
    if (!siteEntry || String(siteEntry.id) !== String(tmdbId)) return false;
    if (tmdbMetadata && tmdbMetadata.title) {
        if (normalizeTitle(siteEntry.title) !== normalizeTitle(tmdbMetadata.title)) return false;
        const siteYear = parseInt(siteEntry.year, 10) || 0;
        if (tmdbMetadata.year && siteYear && Math.abs(siteYear - tmdbMetadata.year) > 1) return false;
    }
    return true;
}

function resolveUrl(baseUrl, reference) {
    if (/^https?:\/\//i.test(reference)) return reference;
    const baseMatch = baseUrl.match(/^(https?:\/\/[^\/?#]+)([^?#]*)/i);
    if (!baseMatch) return reference;
    const [, origin, path] = baseMatch;
    if (reference.indexOf("//") === 0) return baseUrl.split(":")[0] + ":" + reference;
    if (reference.charAt(0) === "/") return origin + reference;
    return origin + path.replace(/[^\/]*$/, "") + reference;
}

function parseHlsVariants(playlistText, playlistUrl) {
    if (!playlistText || playlistText.indexOf("#EXT-X-STREAM-INF") === -1) return [];

    const lines = playlistText.split(/\r?\n/);
    const variants = [];
    lines.forEach((line, index) => {
        const resolutionMatch = /RESOLUTION=\d+x(\d+)/i.exec(line);
        const variantUri = resolutionMatch && lines
            .slice(index + 1)
            .map(candidate => candidate.trim())
            .find(candidate => candidate && candidate[0] !== "#");
        if (variantUri) {
            variants.push({
                url: resolveUrl(playlistUrl, variantUri),
                height: parseInt(resolutionMatch[1], 10) || 0
            });
        }
    });

    if (variants.length === 1) {
        const pathMatch = /^(.*\/)(\d{3,4})x(\d{3,4})\/([^\/?#]+)(\?.*)?$/.exec(variants[0].url);
        if (pathMatch) {
            const [, prefix, , , fileName, query = ""] = pathMatch;
            return [["3840x2160", "2160p"], ["1920x1080", "1080p"]].map(([resolution, quality]) => ({
                url: prefix + resolution + "/" + fileName + query,
                quality
            }));
        }
    }

    const selectVariant = (quality, predicate) => {
        const variant = variants.find(predicate);
        return variant ? [{ url: variant.url, quality }] : [];
    };

    return selectVariant("2160p", variant => variant.height >= 2100)
        .concat(selectVariant("1080p", variant => variant.height >= 1000 && variant.height < 1400));
}

async function fetchMasterStreams(masterUrl) {
    const playlist = await fetchText(masterUrl, HEADERS);
    if (!playlist) return [];
    return parseHlsVariants(playlist.body, playlist.finalUrl).map(variant => {
        const label = (variant.quality === "2160p" ? "\u200B" : "\uFEFF") + "Cno \u2022 " + variant.quality;
        return {
            name: label,
            title: label,
            url: variant.url,
            quality: variant.quality,
            type: "hls"
        };
    });
}

async function fetchAllMasterStreams(masterUrls) {
    const streamGroups = await Promise.all(masterUrls.map(fetchMasterStreams));
    return [].concat(...streamGroups);
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        const isTvShow = mediaType === "tv";
        if (!/^\d+$/.test(String(tmdbId)) || (!isTvShow && mediaType !== "movie")) return [];
        if (isTvShow && (season == null || episode == null)) return [];

        const mediaPath = (isTvShow ? "tv/" : "movie/") + tmdbId;
        const episodeSuffix = isTvShow ? "/" + season + "/" + episode : "";

        const [tmdbMetadata, mediaDetail, showDetail] = await Promise.all([
            fetchTmdbMetadata(tmdbId, mediaType),
            fetchJson(BASE_URL + "/api/" + mediaPath + (isTvShow ? "/episode" + episodeSuffix : ""), HEADERS),
            isTvShow ? fetchJson(BASE_URL + "/api/" + mediaPath, HEADERS) : null
        ]);
        if (!matchesExpectedMedia(isTvShow ? showDetail : mediaDetail, tmdbMetadata, tmdbId)) return [];

        const sources = mediaDetail && Array.isArray(mediaDetail.sources) ? mediaDetail.sources : [];
        let streams = await fetchAllMasterStreams(
            sources
                .filter(source => source && source.kind === "hls" && source.url)
                .map(source => resolveUrl(BASE_URL + "/", source.url))
        );

        if (!streams.length) {
            streams = await fetchAllMasterStreams(
                [18, 19, 20, 21, 22, 23].map(serverId => BASE_URL + "/api/s/" + serverId + "/" + mediaPath + episodeSuffix + "?v=3")
            );
        }

        const seenUrls = new Set();
        return streams
            .filter(stream => !seenUrls.has(stream.url) && seenUrls.add(stream.url))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch (error) {
        return [];
    }
}

module.exports = { getStreams };