const PROVIDER = "SweetFox";
const VO_API = "https://api.eclipsia-nouveau.workers.dev";
const PF_API = "https://punkflix.net";
const VQ_API = "https://q.vidgold.vip";
const PF_ORIGIN = "https://player.cinezo.live";
const VQ_ORIGIN = "https://player.vidqueen.st";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";

const SORT = { "2160p": 4, "1440p": 3, "1080p": 2, "720p": 1 };
const sortTag = q =>
    (4 - (SORT[q] ?? 0))
        .toString(2)
        .padStart(20, "0")
        .replace(/./g, b => (b === "1" ? "\uFEFF" : "\u200B"));

const safe = fn => fn().catch(() => []);

const fetchJson = (url, headers) =>
    fetch(url, { headers })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);

const qualityOf = res => {
    const m = /^(\d+)x(\d+)$/.exec(res || "");
    if (!m) return "1080p";
    const w = +m[1];
    const h = +m[2];
    if (h >= 2000 || w >= 3600) return "2160p";
    if (h >= 1300 || w >= 2400) return "1440p";
    if (w >= 1800) return "1080p";
    if (w >= 1200) return "720p";
    return w >= 700 ? "480p" : "360p";
};

const absUrl = (base, rel) =>
    /^https?:/.test(rel)
        ? rel
        : rel.startsWith("//")
            ? base.split("//")[0] + rel
            : rel[0] === "/"
                ? /^https?:\/\/[^/?#]+/.exec(base)[0] + rel
                : base.replace(/[?#].*$/, "").replace(/[^/]*$/, "") + rel;

const createStream = (source, url, quality, headers, subtitles = []) => {
    const label = `${sortTag(quality)}${PROVIDER} \u2022 ${source}`;
    return {
        name: label,
        title: label,
        url,
        quality,
        headers,
        subtitles
    };
};

const fetchVidout = async (id, isTv, s, e) => {
    const data = await fetchJson(`${VO_API}/${isTv ? `tv/${id}/${s}/${e}` : `movie/${id}`}`);
    if (!data || !data.url) return [];
    const subtitles = (data.subtitles || []).map(({ url, language }) => ({ url, language }));
    return [createStream("VidOut", data.url, "1080p", { Referer: `${VO_API}/` }, subtitles)];
};

const fetchPunkflix = async (id, isTv, s, e) => {
    const source = "Cinezo \u2022 PunkFlix";
    const headers = { "User-Agent": USER_AGENT, Referer: `${PF_ORIGIN}/`, Origin: PF_ORIGIN };
    const data = await fetchJson(
        `${PF_API}/${isTv ? `tv/${id}/${s}/${e}` : `movie/${id}`}.json`,
        { ...headers, Accept: "*/*" }
    );
    const hls = data && data.stream && (data.stream.hls || data.stream.original);
    if (!hls) return [];

    const fallback = [
        createStream(source, hls, qualityOf(data.quality && data.quality.resolution), headers),
    ];

    const res = await fetch(hls, { headers }).catch(() => null);
    const text = res && res.ok ? await res.text() : "";
    const base = (res && res.url) || hls;

    const best = new Map();
    for (const m of text.matchAll(/#EXT-X-STREAM-INF:([^\r\n]*)\r?\n([^\r\n#][^\r\n]*)/g)) {
        const q = qualityOf((/RESOLUTION=(\d+x\d+)/.exec(m[1]) || [])[1]);
        const bw = +(/BANDWIDTH=(\d+)/.exec(m[1]) || [0, 0])[1];
        if (!best.has(q) || bw > best.get(q).bw) best.set(q, { bw, attrs: m[1], url: absUrl(base, m[2].trim()) });
    }

    const top = ["2160p", "1440p", "1080p", "720p", "480p", "360p"].find(k => best.has(k));
    const separate = [...best.values()].some(v => /(AUDIO|SUBTITLES)="/.test(v.attrs));
    if (best.size && (best.size === 1 || separate)) return [createStream(source, hls, top, headers)];

    return best.size
        ? [...best].map(([q, v]) => createStream(source, v.url, q, headers))
        : fallback;
};

const fetchVidqueen = (id, isTv, s, e) =>
    Promise.all(
        Object.entries({ s1: "Bloodstone", s7: "Amethyst" }).map(async ([key, name]) => {
            const data = await fetchJson(
                `${VQ_API}/${isTv ? `tv?id=${id}&season=${s}&episode=${e}` : `movie?id=${id}`}&mode=json&sources=${key}`,
                {
                    "User-Agent": USER_AGENT,
                    Accept: "*/*",
                    "Accept-Language": "en-US,en;q=0.9",
                    "Sec-Fetch-Site": "cross-site",
                    "Sec-Fetch-Mode": "cors",
                    "Sec-Fetch-Dest": "empty",
                    Origin: VQ_ORIGIN,
                    Referer: `${VQ_ORIGIN}/`,
                }
            );
            const src = data && data.source;
            return src && src.url
                ? [
                    createStream(`VidQueen \u2022 ${src.label || name}`, src.url, "1080p", {
                        "User-Agent": USER_AGENT,
                        Origin: VQ_ORIGIN,
                        Referer: `${VQ_ORIGIN}/`,
                    }),
                ]
                : [];
        })
    ).then(r => r.flat());

async function getStreams(tmdbId, mediaType, season, episode) {
    const isTv = mediaType === "tv";
    if (isTv && (season == null || episode == null)) return [];

    const results = await Promise.all(
        [fetchPunkflix, fetchVidout, fetchVidqueen].map(f =>
            safe(() => f(tmdbId, isTv, season, episode))
        )
    );

    const seen = new Set();
    return results.flat().filter(s => !seen.has(s.url) && seen.add(s.url));
}

module.exports = { getStreams };