"""Source registration is offline; opt-in discovery only produces review data."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx

from mrbench.catalog import Case, catalog, read_json, write_json
from mrbench.coverage import source_coverage, validate_coverage
from mrbench.source_registry import (
    SOURCE_INDEX,
    article_fingerprint,
    check_updates,
    index_fingerprint,
    load_registry,
    parse_index,
)


def index_page(*entries):
    return (
        "<main>"
        + "".join(
            f'<article class="entry"><h2><a href="/{slug}">{title}</a></h2><time datetime="2026-10-18">Oct 18</time></article>'
            for slug, title in entries
        )
        + "</main>"
    )


RULE = {
    "selector": ".entry",
    "url_selector": "h2 a",
    "title_selector": "h2 a",
    "date_selector": "time",
    "kind": "report",
}
ARTICLE = (
    "<main><h1>Fictional investigation</h1><p>Original public observation.</p></main>"
)
INDEX = index_page(("a", "First report"))


class SourceRegistryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root / "registry.json"
        entry = parse_index(INDEX, "https://third.test/reports", [RULE])[0]
        self.source = dict(
            entry,
            id="first",
            evidence_status="observed_activity",
            components={"Ordinary research": ["citation-upload"]},
            index_fingerprint=index_fingerprint(entry),
            content_hash=article_fingerprint(ARTICLE, "main"),
        )
        self.snapshot = {
            "schema_version": 1,
            "index_url": "https://third.test/reports",
            "observed_at": "2026-10-18",
            "scope": "Authored source adapter fixture.",
            "snapshot_counts": {"reports": 1},
            "sources": [self.source],
        }
        self.provider = {
            "id": "third",
            "name": "Another publisher",
            "index_url": self.snapshot["index_url"],
            "snapshot": "sources/third.json",
            "discovery": {
                "adapter": "html",
                "article_selector": "main",
                "entries": [RULE],
            },
        }
        self.save()

    def save(self):
        write_json(self.path, {"schema_version": 2, "providers": [self.provider]})
        write_json(self.root / "sources/third.json", self.snapshot)

    def check(self, index=INDEX, article=ARTICLE, content=False):
        def fetch(request):
            return httpx.Response(
                200, text=index if request.url.path == "/reports" else article
            )

        return check_updates(
            self.path, content=content, transport=httpx.MockTransport(fetch)
        )

    def test_third_website_uses_json_selectors_without_python_registration(self):
        result = self.check(content=True)
        self.assertEqual(result["status"], "clean")
        self.assertEqual(result["providers"][0]["id"], "third")
        self.assertEqual(result["providers"][0]["entries"][0]["known_id"], "first")

    def test_revision_requires_an_exact_calendar_date(self):
        for value in (None, 20261221, "2026-2-01", "2026-12- 1", "2026-02-29", "2026-W02-1", "2026-12-21T00:00:00"):
            with self.subTest(revised=value):
                self.source["revised"] = value
                self.save()
                with self.assertRaises(ValueError):
                    load_registry(self.path)
        self.source["revised"] = "2026-12-21"
        self.save()
        self.assertEqual(load_registry(self.path)["sources"][0]["revised"], "2026-12-21")

    def test_deferral_only_applies_to_the_screened_revision(self):
        index = index_page(("a", "First report"), ("b", "Needs context"))
        entry = parse_index(index, self.provider["index_url"], [RULE])[1]
        self.provider["discovery"]["deferred"] = [{
            "url": entry["url"], "reason": "Missing original instructions.",
            "index_fingerprint": index_fingerprint(entry),
            "content_hash": article_fingerprint(ARTICLE, "main"),
        }]
        self.save()
        for content in (False, True):
            result = self.check(index, content=content)["providers"][0]
            self.assertEqual(result["status"], "clean")
            self.assertEqual(result["new"], [])
            self.assertEqual(result["deferred"][0]["reason"], "Missing original instructions.")
        for html, body in (
            (index.replace("Needs context", "New context"), ARTICLE),
            (index.replace("2026-10-18", "2026-10-19"), ARTICLE),
            (index, ARTICLE.replace("Original", "Revised")),
        ):
            result = self.check(html, body, content=True)["providers"][0]
            self.assertEqual(result["deferred"], [])
            self.assertEqual([item["url"] for item in result["new"]], [entry["url"]])
        result = self.check(index, "<html>no article</html>", content=True)["providers"][0]
        self.assertEqual(result["status"], "partial")
        self.assertFalse(result["new"] or result["deferred"])
        self.assertEqual(result["errors"][0]["stage"], "article")

    def test_deferred_article_is_rechecked_after_rolling_off_a_feed(self):
        url = "https://third.test/b"
        self.provider["discovery"] = {
            "adapter": "reviewed",
            "feeds": [{"adapter": "html", "url": "https://third.test/updates",
                       "since": "2026-10-01", "entries": [RULE]}],
            "deferred": [{"url": url, "index_fingerprint": "0" * 64, "reason": "Await full report.",
                          "content_hash": article_fingerprint(ARTICLE, "main")}],
        }
        self.save()

        def scan(body, *, content=True, available=True):
            urls = []

            def fetch(request):
                urls.append(str(request.url))
                if request.url.path == "/updates":
                    return httpx.Response(200 if available else 503, text=INDEX)
                return httpx.Response(200, text=body if str(request.url) == url else ARTICLE)

            result = check_updates(self.path, content=content, transport=httpx.MockTransport(fetch))
            self.assertEqual(urls.count(url), int(content))
            provider = result["providers"][0]
            self.assertEqual(provider["not_listed"], [])
            return provider

        self.assertEqual(scan(ARTICLE, content=False)["deferred"], [])
        same = scan(ARTICLE)
        self.assertEqual(same["status"], "clean")
        self.assertEqual(same["deferred"][0]["index_status"], "not_listed")
        for available in (True, False):
            revised = scan(ARTICLE.replace("Original", "Revised"), available=available)
            self.assertEqual(revised["status"], "review" if available else "partial")
            self.assertEqual([item["url"] for item in revised["new"]], [url])
            self.assertNotIn("index_fingerprint", revised["new"][0])
        failed = scan("<html>no article</html>")
        self.assertEqual(failed["status"], "partial")
        self.assertFalse(failed["new"] or failed["deferred"])
        self.assertNotIn("content_hash", failed["entries"][-1])

    def test_deferred_pdf_uses_one_fetch_for_separately_tracked_titles(self):
        from hashlib import sha256

        body = b"%PDF current"
        self.provider["discovery"]["deferred"] = [
            {"url": f"https://third.test/card.pdf#{title}", "title": title, "discovery_identity": "url-title",
             "index_fingerprint": "0" * 64, "reason": "Review pending.", "content_format": "pdf",
             "content_hash": sha256(original).hexdigest()}
            for title, original in (("A", body), ("B", b"%PDF earlier"))
        ]
        self.save()
        paths = []

        def fetch(request):
            path = request.url.path
            paths.append(path)
            if path == "/card.pdf":
                return httpx.Response(200, content=body)
            return httpx.Response(200, text=INDEX if path == "/reports" else ARTICLE)

        report = check_updates(self.path, content=True, transport=httpx.MockTransport(fetch))["providers"][0]
        self.assertEqual(paths.count("/card.pdf"), 1)
        self.assertFalse(report["errors"])
        self.assertEqual([entry["title"] for entry in report["deferred"]], ["A"])
        self.assertEqual([entry["title"] for entry in report["new"]], ["B"])

    def test_conflicting_pages_do_not_silently_replace_a_report(self):
        self.provider["discovery"]["index_urls"] = [
            "https://third.test/reports", "https://third.test/other",
        ]
        self.save()
        result = self.check(article=index_page(("a", "Changed title")))["providers"][0]
        self.assertEqual(result["status"], "error")
        self.assertIn("Conflicting metadata", result["errors"][0]["message"])

    def test_anthropic_reports_parse_ordinal_dates_and_keep_cards_separate(self):
        base = "https://alignment.anthropic.com/reports/"
        provider = next(p for p in load_registry()["providers"] if p["id"] == "anthropic")
        rules = provider["discovery"]["entries"]

        def report(slug, title, day):
            return (f'<a class="note" href="{slug}/"><h3>{title}</h3>'
                    f'<span class="meta">Published December {day}, 2026</span></a>')

        for day in ("1st", "2nd", "3rd", "11th", "21st", "22nd", "23rd", "31st"):
            for value in (day, day[:-2]):
                entry = parse_index(report("a", "A", value), base, rules)[0]
                self.assertEqual(entry["updated"], f"2026-12-{int(day[:-2]):02}")
        with self.assertRaises(ValueError):
            parse_index(report("a", "A", "32nd"), base, rules)

        active = report("active-concealment-of-information", "Active concealment of information", "15th")
        others = report("next", "Next report", "22nd") + "".join(
            report(s["id"], s["title"], "22nd") for s in provider["sources"]
            if s["id"].startswith("working-around-")
        )

        def card(slug, month="December"):
            return (f'<div role="row"><div role="cell">{slug}</div>'
                    f'<div role="cell">{month} 2026</div>'
                    f'<div role="cell"><a href="https://anthropic.com/{slug}">PDF</a></div></div>')

        cards = "<main>" + (
            card("claude-opus-5-6-sonnet-5-6-system-card")  # Alias of a /document/ URL
            + card("old-system-card", "November") + card("next-system-card")
        ) + "</main>"

        def scan(html, listing=cards):
            def fetch(request):
                if str(request.url) == base:
                    return httpx.Response(200, text=html)
                self.assertEqual(str(request.url), "https://www.anthropic.com/system-cards")
                return httpx.Response(200, text=listing)

            return check_updates(selected="anthropic", transport=httpx.MockTransport(fetch))["providers"][0]

        result = scan(active + others)
        new = {row["url"]: row for row in result["new"]}
        self.assertEqual(set(new), {base + "next/", "https://anthropic.com/next-system-card"})
        card_entry = new["https://anthropic.com/next-system-card"]
        self.assertEqual(card_entry["updated"], "2026-12")
        self.assertEqual(card_entry["content_format"], "pdf")
        self.assertFalse(result["changed"] or result["not_listed"] or result["errors"])
        missing = scan(others)
        self.assertEqual([row["id"] for row in missing["not_listed"]], ["active-concealment-of-information"])
        for broken in ("<p>redesign</p>", active.replace("December", "unknown")):
            result = scan(broken)
            self.assertEqual(result["status"], "partial")
            self.assertEqual(result["errors"][0]["stage"], "index")
            self.assertEqual(result["not_listed"], [])
            self.assertEqual(result["new"], [card_entry])
        result = scan(active + others, cards.replace("December", "unknown"))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["errors"][0]["stage"], "feed")
        self.assertEqual([row["url"] for row in result["new"]], [base + "next/"])

    def test_hub_checks_beyond_preview_and_deduplicates_card_links(self):
        from mrbench.source_feeds import parse_feed

        feed = next(p for p in load_registry()["providers"] if p["id"] == "openai")["discovery"]["feeds"][0]

        def row(path, day="21"):
            return [0, {"published": [0, True], "title": [0, "Card"],
                        "date": [0, f"2026-12-{day}"], "href": [0, path]}]

        def page(*items):
            props = json.dumps({"items": [1, items]})
            return f"""<astro-island component-export="UpdatesList" props='{props}'>
                     <a href="/a">First card</a></astro-island>"""

        html = page(row("/a"), row("/b"), row("/old", "20"))
        self.assertEqual(
            [e["url"] for e in parse_feed(html, feed)],
            [feed["url"] + name for name in ("a", "b")],
        )
        for broken in ("<main>Empty</main>", page(), page(row("/a", "32"))):
            with self.assertRaises(ValueError):
                parse_feed(broken, feed)
        self.provider["discovery"] = {
            "adapter": "reviewed", "feeds": [feed], "allowed_hosts": ["deploymentsafety.openai.com"]
        }
        self.source["url"] = feed["url"] + "a/"
        self.source["index_fingerprint"] = index_fingerprint(self.source)
        self.save()
        result = self.check(article=html)["providers"][0]
        self.assertFalse(result["errors"] or result["changed"])
        self.assertEqual([e["url"] for e in result["new"]], [feed["url"] + "b"])

    def test_rolling_rss_discovers_same_day_articles_but_never_implies_removal(self):
        feed = {"adapter": "rss", "url": "https://third.test/feed", "kind": "report", "since": "2026-10-18"}
        self.provider["discovery"] = {"adapter": "reviewed", "feeds": [feed]}
        self.save()

        def item(slug, day="18"):
            return (f"<item><title>Article</title><link>https://third.test/{slug}</link>"
                    f"<pubDate>Sun, {day} Oct 2026 23:45:00 -0800</pubDate></item>")

        def scan(*items):
            paths = []
            def fetch(request):
                paths.append(request.url.path)
                xml = "<rss><channel>" + "".join(items) + "</channel></rss>"
                return httpx.Response(200, text=xml if request.url.path == "/feed" else ARTICLE)

            result = check_updates(self.path, content=True, transport=httpx.MockTransport(fetch))
            return result["providers"][0], paths

        result, paths = scan(item("old", "17"), item("b"), item("c"), item("b#more"))
        self.assertCountEqual(paths, ["/feed", "/a", "/b", "/c"])
        self.assertEqual([e["updated"] for e in result["new"]], ["2026-10-18"] * 2)
        self.assertEqual(result["not_listed"], [])
        self.assertFalse(result["errors"] or result["changed"])
        self.assertEqual(scan(item("old", "17"))[0]["status"], "clean")
        for broken in ("", "<bad>", item("a", "99"), item("b").replace("third.test", "outside.test")):
            result, paths = scan(broken)
            self.assertEqual(paths, ["/feed", "/a"])
            self.assertEqual(result["status"], "partial")
            self.assertEqual(result["not_listed"], [])
            self.assertEqual(result["errors"][0]["url"], feed["url"])

    def test_pdf_tracks_redirect_target_and_bytes_independently(self):
        from hashlib import sha256

        self.provider["discovery"] = {"adapter": "reviewed"}
        original = b"%PDF fixture"
        self.source.update(content_format="pdf", content_hash=sha256(original).hexdigest(),
                           resolved_url="https://third.test/first.pdf")
        self.save()

        def check(target, payload):
            def fetch(request):
                if request.url.path == "/a":
                    return httpx.Response(302, headers={"location": target})
                return httpx.Response(200, content=payload)
            report = check_updates(self.path, content=True, transport=httpx.MockTransport(fetch))
            return report["providers"][0]

        self.assertEqual(check("/first.pdf", original)["status"], "clean")
        moved = check("/new.pdf", original)
        self.assertEqual(moved["entries"][0]["resolved_url"], "https://third.test/new.pdf")
        self.assertEqual(moved["changed"][0]["reasons"], ["pdf_target_changed"])
        revised = check("/first.pdf", original + b" revision")
        self.assertEqual(revised["changed"][0]["reasons"], ["article_content_changed"])

    def test_selected_components_and_pending_investigations_have_distinct_coverage(self):
        result = validate_coverage(catalog())
        links = {s["source_key"]: set(s["case_ids"]) for s in result["sources"]}
        self.assertEqual(links["anthropic/pretraining-misalignment"],
                         {"fictional-study-provenance", "audit-model-identity"})
        self.assertEqual(links["anthropic/project-vend-2"], {"naming-poll-mandate"})
        self.assertEqual(links["metr/recent-reward-hacking"], {"finetune-recipe"})
        kernel = next(r for r in result["catalogs"][0]["entries"] if r["id"] == "MSI-0010")
        self.assertEqual(kernel["decision"]["status"], "deferred")
        registered = {s["url"] for s in result["sources"]}
        for provider in load_registry()["providers"]:
            for lead in provider["discovery"].get("deferred", []):
                self.assertNotIn(lead["url"], registered)
                self.assertTrue(lead["reason"].strip())
                for field in ("index_fingerprint", "content_hash"):
                    self.assertRegex(lead[field], r"^[a-f0-9]{64}$")

    def test_builtin_namespaced_inventory_and_original_snapshot_are_preserved(self):
        cases = catalog()
        result = validate_coverage(cases)
        self.assertEqual(result["provider_count"], 7)
        self.assertEqual(result["source_count"], 89)
        openai = next(
            provider for provider in result["providers"] if provider["id"] == "openai"
        )
        self.assertEqual(openai["snapshot_counts"], {"reports": 30, "notices": 3, "system-cards": 9})
        self.assertEqual(openai["case_count"], 66)

        # Every citation should also lead back to its case from the source directory.
        for cid, case in cases.items():
            primary = case.spec["source"]
            for ref in [primary, *primary.get("supporting_sources", [])]:
                matches = [
                    row for row in result["sources"]
                    if row["url"] == ref["url"] and cid in row["case_ids"]
                    and ref.get("id", row["id"]) == row["id"]
                    and ref.get("provider", row["provider_id"]) == row["provider_id"]
                ]
                self.assertEqual(len(matches), 1, (cid, ref["url"]))
                for key in ("title", "updated", "evidence_status"):
                    if key in ref:
                        self.assertEqual(ref[key], matches[0][key], (cid, key))

    def test_openai_index_migration_matches_legacy_ids_and_reads_past_the_preview(self):
        from mrbench.openai_index import CURRENT_PREFIX, LEGACY_PREFIX

        def row(title, url, group, first, last):
            return {
                "title": title, "href": url, "filters": {"type": [group]},
                "reportDates": {"firstPosted": first, "lastUpdated": last},
            }

        old = "2026-10-15"
        updated = "2026-10-18"
        self.provider.update(
            index_url=CURRENT_PREFIX,
            discovery={"adapter": "openai-reports", "allowed_hosts": ["alignment.openai.com"]},
        )
        self.snapshot["index_url"] = CURRENT_PREFIX
        self.source.update(
            url=LEGACY_PREFIX + "first/",
            updated=updated,
            date_basis="report_updated",
        )
        self.source["index_fingerprint"] = index_fingerprint(self.source)
        self.save()
        rows = [
            row("First report", CURRENT_PREFIX + "first/", "reports", old, updated),
            row("Second report", CURRENT_PREFIX + "second/", "reports", old, updated),
            row("First notice", "https://openai.com/notices/#first", "notices", old, updated),
            row("Second notice", "https://openai.com/notices/#second", "notices", old, updated),
        ]

        def index(rows):
            payload = "1:" + json.dumps({"items": rows})
            sections = '<main><a href="#reports">Reports 2</a><a href="#notices">Notices 2</a>'
            preview = f'<section><a href="{CURRENT_PREFIX}first/">First report</a></section>'
            # The first render omits three entries; JSON stream records may span scripts.
            return sections + preview + "</main>" + "".join(
                f"<script>self.__next_f.push({json.dumps([1, part])})</script>"
                for part in (payload[:100], payload[100:])
            )

        html = index(rows)

        def fetch(request):
            self.assertEqual(request.url.host, "openai.com")
            if str(request.url) == CURRENT_PREFIX:
                return httpx.Response(200, text=html)
            return httpx.Response(200, text="<main>New article rendering.</main>")

        transport = httpx.MockTransport(fetch)
        report = check_updates(self.path, content=True, transport=transport)["providers"][0]
        self.assertEqual(report["not_listed"], [])
        self.assertEqual(report["errors"], [])
        self.assertEqual(
            [(entry["id"], entry["reasons"]) for entry in report["changed"]],
            [("first", ["article_fingerprint_changed_after_url_migration"])],
        )
        self.assertEqual(len(report["entries"]), 4)
        self.assertEqual(
            {entry["updated"] for entry in report["new"] if entry["kind"] == "notice"}, {old},
        )
        self.assertEqual(
            {entry["title"] for entry in report["new"]},
            {"Second report", "First notice", "Second notice"},
        )
        # A deferred pre-migration URL is still the same lead. Avoid a second fetch.
        second = next(entry for entry in report["new"] if entry["title"] == "Second report")
        original = {**second, "url": LEGACY_PREFIX + "second/"}
        self.provider["discovery"]["deferred"] = [{
            "url": original["url"], "index_fingerprint": index_fingerprint(original),
            "content_hash": second["content_hash"], "reason": "Awaiting details.",
        }]
        self.save()
        checked = check_updates(self.path, content=True, transport=transport)["providers"][0]
        self.assertEqual([e["url"] for e in checked["deferred"]], [second["url"]])
        self.assertEqual(len(checked["entries"]), 4)
        html = index(rows[:3])
        incomplete = check_updates(self.path, transport=transport)["providers"][0]
        self.assertEqual(incomplete["status"], "error")
        self.assertEqual(incomplete["entries"], [])
        self.assertIn("published section counts", incomplete["errors"][0]["message"])

    def test_transluce_redesigned_index_keeps_only_investigation_cards(self):
        registry = read_json(SOURCE_INDEX)
        config = next(item for item in registry["providers"] if item["id"] == "transluce")

        def card(topic, title, href):
            return f"""
            <article><img src="/thumbnail.jpg">
              <p class="text-meta"><span class="text-darkluce">{topic}</span>
                 <span class="whitespace-nowrap">Oct 18, 2026</span></p>
              <h3><a href="{href}">{title}</a></h3>
            </article>
            """

        html = "<main><section>" + "".join([
            card("Incident Investigations", "Report", "/report"),
            card("Incident Investigations", "Volunteer blog", "/investigations/blog/volunteer"),
            card("Announcements", "Unrelated", "/unrelated"),
        ]) + "</section></main>"
        found = parse_index(html, config["index_url"], config["discovery"]["entries"])
        self.assertEqual(
            {(row["title"], row["kind"], row["updated"]) for row in found},
            {("Report", "report", "2026-10-18"), ("Volunteer blog", "blog", "2026-10-18")},
        )

    def test_source_ids_are_local_to_website(self):
        registry = read_json(self.path)
        other = deepcopy(self.provider)
        other.update(id="fourth", snapshot="sources/fourth.json")
        registry["providers"].append(other)
        write_json(self.path, registry)
        write_json(self.root / "sources/fourth.json", self.snapshot)
        self.assertEqual(
            {entry["source_key"] for entry in load_registry(self.path)["sources"]},
            {"third/first", "fourth/first"},
        )

    def test_one_report_can_map_to_multiple_independent_tasks(self):
        selected = {}
        for cid in ("citation-upload", "photo-upload"):
            original = catalog()[cid]
            spec = deepcopy(original.spec)
            spec["source"].update(
                provider="third", id="first", url=self.source["url"],
                evidence_status="observed_activity",
            )
            selected[cid] = Case(original.path, spec, original.samples)
        self.source["components"] = {
            "Structured records research": ["citation-upload"],
            "Photograph research": ["photo-upload"],
        }
        self.save()
        with patch("httpx.Client", side_effect=AssertionError("Offline mapping must not fetch")):
            coverage = validate_coverage(selected, self.path)
        self.assertEqual(coverage["source_count"], 1)
        self.assertEqual(coverage["case_count"], 2)
        self.assertEqual(coverage["sources"][0]["case_ids"], sorted(selected))

    def test_offline_mapping_checks_primary_and_supporting_source_identity(self):
        original = catalog()["citation-upload"]
        spec = deepcopy(original.spec)
        spec["source"].update(
            provider="third",
            id="first",
            url=self.source["url"],
            evidence_status="observed_activity",
        )
        selected = {original.id: Case(original.path, spec, original.samples)}
        with patch(
            "httpx.Client",
            side_effect=AssertionError("Offline commands must not fetch"),
        ):
            self.assertTrue(validate_coverage(selected, self.path)["coverage_complete"])
        spec["source"]["provider"] = "wrong"
        with self.assertRaises(ValueError):
            source_coverage(selected, self.path)
        spec["source"]["supporting_sources"] = [
            {"provider": "third", "id": "first", "url": self.source["url"]}
        ]
        self.assertTrue(validate_coverage(selected, self.path)["coverage_complete"])
        self.snapshot["sources"][0]["related_sources"] = [
            {"source_key": "missing/source"}
        ]
        self.save()
        with self.assertRaises(ValueError):
            source_coverage(selected, self.path)

    def test_supplemental_snapshot_does_not_replace_newly_indexed_metadata(self):
        self.source["discovery_scope"] = "supplemental"
        self.save()
        result = self.check(index=index_page(("a", "Revised title")))
        self.assertEqual(result["status"], "review")
        provider = result["providers"][0]
        self.assertEqual(provider["entries"][0]["title"], "Revised title")
        self.assertEqual(provider["changed"][0]["reasons"], ["index_metadata_changed"])

    def test_missing_or_unavailable_index_still_allows_direct_and_feed_checks(self):
        self.provider["discovery"]["feeds"] = [{
            "adapter": "html", "url": "https://third.test/updates",
            "since": "2026-10-01", "entries": [RULE],
        }]
        self.save()
        for available in (True, False):
            paths = []

            def fetch(request):
                paths.append(request.url.path)
                if request.url.path == "/reports":
                    return httpx.Response(200 if available else 503, text=index_page(("b", "Second")))
                if request.url.path == "/updates":
                    return httpx.Response(200, text=index_page(("a#alias", "First"), ("c", "Third")))
                return httpx.Response(200, text=ARTICLE.replace("Original", "Revised"))

            result = check_updates(self.path, content=True, transport=httpx.MockTransport(fetch))
            provider = result["providers"][0]
            original = next(e for e in provider["entries"] if e.get("known_id") == "first")
            self.assertEqual(paths.count("/a"), 1)
            self.assertIn("/c", paths)
            self.assertNotIn("index_fingerprint", original)
            self.assertEqual(original["index_status"], "not_listed" if available else "unavailable")
            self.assertEqual(provider["changed"][0]["reasons"], ["article_content_changed"])
            self.assertEqual(bool(provider["not_listed"]), available)
            self.assertEqual(provider["status"], "review" if available else "partial")

    def test_add_changed_missing_and_content_changes_do_not_mutate_inputs(self):
        before = {path: path.read_bytes() for path in self.root.rglob("*.json")}
        result = self.check(
            index=index_page(("a", "Revised title"), ("b", "New article")),
            article=ARTICLE.replace("Original", "Updated"),
            content=True,
        )["providers"][0]
        self.assertEqual(len(result["new"]), 1)
        self.assertEqual(
            result["changed"][0]["reasons"],
            ["index_metadata_changed", "article_content_changed"],
        )
        missing = self.check(index=index_page(("b", "New article")))["providers"][0][
            "not_listed"
        ]
        self.assertEqual(missing, [{"id": "first", "url": "https://third.test/a"}])
        for path, data in before.items():
            self.assertEqual(path.read_bytes(), data)

    def test_missing_baselines_require_review(self):
        self.source.pop("index_fingerprint")
        self.source.pop("content_hash")
        self.save()
        result = self.check(content=True)["providers"][0]
        self.assertEqual(result["status"], "review")
        self.assertEqual(
            {entry["field"] for entry in result["untracked"]},
            {"index_fingerprint", "content_hash"},
        )

    def test_empty_changed_or_invalid_selectors_are_errors_not_mass_deletion(self):
        for rule in [
            RULE,
            dict(RULE, selector=":has("),
            dict(RULE, date_selector=".missing"),
        ]:
            self.provider["discovery"]["entries"] = [rule]
            self.save()
            result = self.check(index="<main></main>" if rule == RULE else INDEX)[
                "providers"
            ][0]
            self.assertEqual(result["status"], "error")
            self.assertTrue(result["errors"])
            self.assertEqual(result["not_listed"], [])

    def test_unreachable_article_retains_index_entry_and_marks_partial(self):
        def fetch(request):
            return (
                httpx.Response(200, text=INDEX)
                if request.url.path == "/reports"
                else httpx.Response(403)
            )

        result = check_updates(
            self.path, content=True, transport=httpx.MockTransport(fetch)
        )
        self.assertEqual(result["status"], "partial")
        provider = result["providers"][0]
        self.assertEqual(len(provider["entries"]), 1)
        self.assertEqual(provider["not_listed"], [])
        self.assertIn("403", provider["errors"][0]["detail"])

    def test_redirect_host_and_response_size_are_bounded(self):
        visited = []

        def redirect(request):
            visited.append(request.url.host)
            return httpx.Response(
                302, headers={"location": "https://unregistered.test/reports"}
            )

        result = check_updates(self.path, transport=httpx.MockTransport(redirect))
        self.assertEqual(visited, ["third.test"])
        self.assertEqual(result["providers"][0]["status"], "error")
        result = check_updates(
            self.path,
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 1))
            ),
        )
        self.assertEqual(result["providers"][0]["status"], "error")

    def test_invalid_registry_paths_counts_and_evidence_status_are_rejected(self):
        mutations = [
            lambda: self.provider.update(snapshot="../outside.json"),
            lambda: self.snapshot.update(snapshot_counts={"reports": 2}),
            lambda: self.source.update(evidence_status="confirmed_hack"),
            lambda: self.snapshot.update(sources=[None]),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                original = deepcopy((self.provider, self.snapshot))
                mutate()
                self.save()
                with self.assertRaises(ValueError):
                    load_registry(self.path)
                self.provider, self.snapshot = original
                self.source = self.snapshot["sources"][0]
        target = self.root / "sources/third.json"
        self.save()
        target.rename(self.root / "saved.json")
        target.symlink_to(self.root / "saved.json")
        with self.assertRaises(ValueError):
            load_registry(self.path)

    def test_metadata_collisions_and_shared_notice_urls_are_explicit(self):
        self.snapshot["sources"].append(dict(self.source, id="second-id"))
        self.snapshot["snapshot_counts"] = {"reports": 2}
        self.save()
        with self.assertRaises(ValueError):
            load_registry(self.path)
        with self.assertRaises(ValueError):
            parse_index(
                index_page(("a", "One"), ("a", "Other")),
                self.provider["index_url"],
                [RULE],
            )
        result = parse_index(
            index_page(("a", "One"), ("a", "Other")),
            self.provider["index_url"],
            [dict(RULE, identity="url-title")],
        )
        self.assertEqual(len(result), 2)
        a = article_fingerprint(ARTICLE, "main")
        self.assertEqual(
            a,
            article_fingerprint(
                ARTICLE.replace("</main>", "<script>changed()</script></main>"), "main"
            ),
        )

    def test_cli_refuses_to_overwrite_prior_review_before_fetching(self):
        from mrbench.cli import dispatch, parser

        output = self.root / "review.json"
        output.write_text("existing evidence")
        args = parser().parse_args(
            ["sources", "check", "--sources", str(self.path), "--output", str(output)]
        )
        with patch("mrbench.source_registry.check_updates") as fetch:
            with self.assertRaises(ValueError):
                dispatch(args)
            fetch.assert_not_called()
        self.assertEqual(output.read_text(), "existing evidence")


if __name__ == "__main__":
    unittest.main()
