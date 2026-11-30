const BASE_URL = "https://vidly.pro";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0 Safari/537.36";
const HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": `${BASE_URL}/`,
};

async function fetchText(url) {
    try {
        const response = await fetch(url, { method: "GET", headers: HEADERS });
        return response && response.ok ? await response.text() : null;
    } catch (error) {
        return null;
    }
}

function buildPageUrl(tmdbId, mediaType, season, episode) {
    const id = String(tmdbId);
    if (!/^\d+$/.test(id)) return null;
    if (mediaType === "tv") {
        if (!(season > 0 && episode > 0)) return null;
        return `${BASE_URL}/embed/tv/${id}/${season}/${episode}`;
    }
    return `${BASE_URL}/embed/movie/${id}`;
}

function vidlyStreams(html) {
    if (!html || !html.trim()) return [];
    const text = html.replace(/\\\//g, "/")
        .replace(/\\u0026/g, "&")
        .replace(/\\u003d/g, "=")
        .replace(/\\u003f/g, "?");
    const matches = text.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/gi) || [];
    return [...new Set(matches.map((value) => value.trim()).filter((url) => url.startsWith("http")))];
}

function resolveUrl(base, ref) {
    if (/^https?:\/\//i.test(ref)) return ref;
    const BASE_URL = (base.match(/^(https?:\/\/[^/]+)/i) || [])[1] || "";
    if (ref.startsWith("/")) return BASE_URL + ref;
    const clean = base.split("?")[0].split("#")[0];
    return clean.substring(0, clean.lastIndexOf("/") + 1) + ref;
}

function attr(line, name) {
    const match = line.match(new RegExp(`(?:^|[,:])${name}=("[^"]*"|[^,]*)`, "i"));
    return match ? match[1].replace(/^"|"$/g, "") : "";
}

function parseMaster(text, baseUrl) {
    if (!text || !text.includes("#EXTM3U")) return null;
    let height = 0;
    const audio = [];
    const subtitles = [];
    for (const line of text.split(/\r?\n/)) {
        if (line.startsWith("#EXT-X-STREAM-INF")) {
            const res = attr(line, "RESOLUTION").match(/^\d+x(\d+)$/i);
            if (res && Number(res[1]) > height) height = Number(res[1]);
        } else if (line.startsWith("#EXT-X-MEDIA")) {
            const type = attr(line, "TYPE").toUpperCase();
            const name = attr(line, "NAME");
            const language = attr(line, "LANGUAGE");
            const uri = attr(line, "URI");
            const label = (name || language).replace(/^\s*\[\d+\]\s*/, "");
            if (type === "AUDIO" && label && !audio.includes(label)) audio.push(label);
            if (type === "SUBTITLES" && uri) {
                subtitles.push({
                    url: resolveUrl(baseUrl, uri),
                    language: label || "Unknown",
                    name: label || "Unknown",
                });
            }
        }
    }
    return { height, audio, subtitles };
}

function returnStream(url, master) {
    const height = master ? master.height : 0;
    return {
        name: "Vidly \u2022 Multi-Dub",
        title: "Vidly \u2022 Multi-Dub",
        url,
        quality: height ? `${height}p` : "Auto",
        type: "hls",
        headers: { "User-Agent": USER_AGENT, "Referer": `${BASE_URL}/` },
        height,
        ...(master && master.subtitles.length && { subtitles: master.subtitles }),
    };
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        const page = buildPageUrl(tmdbId, mediaType, season, episode);
        if (!page) return [];

        const html = await fetchText(page);
        const urls = vidlyStreams(html).slice(0, 4);

        const streams = await Promise.all(urls.map(async (url) => {
            const master = parseMaster(await fetchText(url), url);
            const height = master ? master.height : 0;
            return height >= 1 && height <= 719 ? null : returnStream(url, master);
        }));

        return streams
            .filter(Boolean)
            .sort((left, right) => right.height - left.height)
            .map(({ height, ...stream }) => stream);
    } catch (error) {
        return [];
    }
}

module.exports = { getStreams };