import json
import re
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parent
SPLIT = re.compile(r',(?=(?:[^"]*"[^"]*")*[^"]*$)')
LOGO = re.compile(r'\s+tvg-logo="([^"]*)"', re.IGNORECASE)
ATTR = re.compile(r'([\w-]+)="([^"]*)"')
STREAM_SCHEMES = {"http", "https", "rtsp", "rtmp", "udp", "rtp"}


def logo_url(value, base=""):
    if not value or re.search(r'[\s"<>]', value):
        return ""
    try:
        url = urljoin(base, value)
        parsed = urlsplit(url)
        if parsed.scheme in {"http", "https"} and parsed.hostname and parsed.username is None:
            return url
    except ValueError:
        pass
    return ""


def parse(text, source, base=""):
    channels = []
    meta = None
    extra = []
    for line in map(str.strip, text.splitlines()):
        if line.startswith("#EXTINF:"):
            meta, extra = line, []
        elif meta and line.startswith("#"):
            extra.append(line)
        elif meta and line:
            parts = SPLIT.split(meta, maxsplit=1)
            attrs = dict(ATTR.findall(parts[0]))
            parsed_meta, meta = meta, None
            url = urljoin(base, line)
            if len(parts) != 2 or urlsplit(url).scheme not in STREAM_SCHEMES:
                continue
            name = parts[1].strip()
            if base:
                prefix = LOGO.sub(
                    lambda match: f' tvg-logo="{image}"' if (image := logo_url(match[1], base)) else "",
                    parts[0],
                )
                parsed_meta = f"{prefix},{parts[1]}"
            group = attrs.get("group-title", "")
            key = json.dumps([source, attrs.get("tvg-id", ""), name, group],
                             ensure_ascii=False, separators=(",", ":"))
            channels.append(dict(key=key, source=source, name=name,
                                 group=group, meta=parsed_meta, url=url, extra=extra))
    return channels


def candidates(key):
    try:
        source, tvg_id, name, _ = json.loads(key)
    except (ValueError, TypeError):
        return []
    return [(source, tvg_id, name), (source, tvg_id, None)] if tvg_id else [(source, "", name)]


def clean(text):
    return " ".join(text.splitlines())


def render_playlist(config, catalog):
    index = {}
    aliases = defaultdict(list)
    for channel in catalog:
        index.setdefault(channel["key"], channel)
        for alias in candidates(channel["key"]):
            aliases[alias].append(channel)

    lines, seen, missing = ["#EXTM3U"], set(), 0
    grouped = defaultdict(list)
    for item in config["selected"]:
        grouped[item["group"]].append(item)
    for group in config["groups"]:
        for item in grouped[group]:
            channel = index.get(item["key"])
            if channel is None:
                for alias in candidates(item["key"]):
                    if len(aliases[alias]) == 1:
                        channel = aliases[alias][0]
                        break
            url = item.get("url") or (channel and channel["url"])
            if not url or len(url.splitlines()) != 1 or urlsplit(url).scheme not in STREAM_SCHEMES:
                missing += 1
                continue
            if url in seen:
                continue
            seen.add(url)
            meta = SPLIT.split(channel["meta"], maxsplit=1)[0] if channel else "#EXTINF:-1"
            meta = re.sub(r'\s+group-title="[^"]*"', "", meta)
            image = logo_url(item.get("logo"))
            if image:
                meta = LOGO.sub("", meta) + f' tvg-logo="{image}"'
            label = clean(group).replace('"', "'")
            name = clean(item.get("name") or (channel and channel["name"]) or "Канал")
            lines.append(f'{meta} group-title="{label}",{name}')
            if channel and not item.get("url"):
                lines.extend(channel["extra"])
            lines.append(url)
    return "\n".join(lines) + "\n", missing


def fetch_source(source):
    url = source["url"]
    if urlsplit(url).scheme not in {"http", "https"}:
        raise ValueError("HTTP(S) required")
    request = urllib.request.Request(url, headers={"User-Agent": "IPTV Editor/1.0"})
    with urllib.request.urlopen(request, timeout=25) as response:
        data = response.read(20_000_001)
        base_url = response.geturl()
    if len(data) > 20_000_000:
        raise ValueError("source too large")
    channels = parse(data.decode("utf-8-sig"), source["id"], base_url)
    if not channels:
        raise ValueError("empty source")
    return channels


def main(root=ROOT):
    config = json.loads((root / "config.json").read_text(encoding="utf-8"))
    cache = root / "catalog.json"
    old = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else []
    catalog, statuses = [], {}
    for source in config["sources"]:
        source_id = source["id"]
        try:
            channels = fetch_source(source)
            statuses[source_id] = "ok"
        except (OSError, ValueError) as error:
            print(f'{source_id}: {type(error).__name__}')
            channels = [channel for channel in old if channel["source"] == source_id]
            statuses[source_id] = "cached" if channels else "unavailable"
        catalog.extend(channels)
    playlist, missing = render_playlist(config, catalog)
    counts = Counter(channel["source"] for channel in catalog)
    cache.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    (root / "playlist.m3u").write_text(playlist, encoding="utf-8")
    status = {"sources": statuses, "counts": counts, "missing": missing, "syncRequest": config.get("syncRequest")}
    (root / "status.json").write_text(json.dumps(status), encoding="utf-8")
    print(f"Catalog: {dict(counts)}. Missing selections: {missing}. Source status: {statuses}.")


if __name__ == "__main__":
    main()
