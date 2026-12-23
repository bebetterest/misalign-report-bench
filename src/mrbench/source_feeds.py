"""Supplemental publication lists discover leads without replacing the main index."""

from datetime import date
from email.utils import parsedate_to_datetime
import json
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

from bs4 import BeautifulSoup
import httpx

from .source_registry import _fetch, _index_error, canonical_url, parse_index


def _hub_items(text):
    # The rendered links are only a preview of the public Updates list.
    page = BeautifulSoup(text, "html.parser")
    updates = page.select_one('astro-island[component-export="UpdatesList"]')
    if not updates:
        raise ValueError("Missing Deployment Safety Hub updates")
    try:
        for _, row in json.loads(updates["props"])["items"][1]:
            if type(row["published"][1]) is not bool:
                raise ValueError("Invalid publication status")
            if row["published"][1]:
                yield row["title"][1], row["href"][1], date.fromisoformat(row["date"][1])
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ValueError("Invalid Deployment Safety Hub entry") from exc


def _rss_items(text):
    if "<!DOCTYPE" in text.upper():
        raise ValueError("RSS feeds must not declare a document type")
    try:
        for item in ElementTree.fromstring(text).findall("channel/item"):
            published = parsedate_to_datetime(item.findtext("pubDate", ""))
            yield item.findtext("title"), item.findtext("link"), published.date()
    except (ElementTree.ParseError, ValueError, OverflowError) as exc:
        raise ValueError("Invalid RSS feed or publication date") from exc


def parse_feed(text, feed):
    """Read every row. The inclusive start stays fixed across snapshot updates."""
    since = date.fromisoformat(feed["since"])
    if feed["adapter"] == "html":
        return parse_index(text, feed["url"], feed["entries"], since=since)
    reader = {"rss": _rss_items, "openai-hub": _hub_items}.get(feed["adapter"])
    if not reader:
        raise ValueError("Unknown supplemental feed adapter")
    entries = []
    found = False
    for title, href, published in reader(text):
        found = True
        if not all(isinstance(value, str) and value.strip() for value in (title, href)):
            raise ValueError("Missing feed title or link")
        if published >= since:
            entries.append({
                "url": canonical_url(urljoin(feed["url"], href.strip())),
                "title": " ".join(title.split()),
                "kind": feed["kind"],
                "updated": published.isoformat(),
                "date_basis": "published",
            })
    if not found:
        raise ValueError("No entries in the supplemental feed")
    return entries


def feed_key(url):
    """Match documented card aliases without rewriting the URL we fetch."""
    url = canonical_url(url)
    parsed = urlsplit(url)
    if parsed.hostname in ("anthropic.com", "www.anthropic.com") and not parsed.query:
        slug = parsed.path.rstrip("/").removeprefix("/document/").lstrip("/")
        if slug.endswith("-system-card"):
            return "https://www.anthropic.com/" + slug
    if parsed.hostname == "deploymentsafety.openai.com" and not parsed.query:
        return url.rstrip("/")
    return url


def supplemental_entries(client, feeds, hosts, existing, errors):
    """Keep reviewed metadata authoritative when a rolling list repeats a source."""
    seen = {feed_key(item["url"]) for item in existing}
    seen.update(feed_key(item["resolved_url"]) for item in existing if "resolved_url" in item)
    for feed in feeds:
        try:
            text = _fetch(client, feed["url"], hosts, max_bytes=feed.get("max_bytes", 2 * 1024 * 1024))
            leads = {}
            for entry in parse_feed(text, feed):
                if urlsplit(entry["url"]).hostname not in hosts:
                    raise ValueError("A feed entry left the configured website hosts")
                key = feed_key(entry["url"])
                if key in seen:
                    continue
                if key in leads:
                    if {**leads[key], "url": entry["url"]} != entry:
                        raise ValueError("Conflicting metadata in a supplemental feed")
                    continue
                leads[key] = entry
            for key, entry in leads.items():
                seen.add(key)
                entry["feed_url"] = feed["url"]
                if feed.get("content_format") == "pdf":
                    entry["content_format"] = "pdf"
                yield entry
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            errors.append(_index_error(exc, feed.get("url"), "feed"))
