import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sync import main, parse, render_playlist


def sample(name="Новини", group="News", url="live.m3u8"):
    return parse(f'#EXTM3U\n#EXTINF:-1 tvg-id="one" group-title="{group}" tvg-logo="https://example.org/a,b",{name}\n#EXTVLCOPT:http-user-agent=Test\n{url}\n',
                 "ua", "https://example.org/list.m3u")


class PlaylistTests(unittest.TestCase):
    def test_metadata_and_custom_groups(self):
        channels = sample()
        config = {"groups": ["Кіно"], "selected": [
            {"key": channels[0]["key"], "group": "Кіно", "name": "Мій канал"}]}
        playlist, missing = render_playlist(config, channels)
        self.assertEqual(missing, 0)
        self.assertIn('tvg-logo="https://example.org/a,b" group-title="Кіно",Мій канал', playlist)
        self.assertIn("#EXTVLCOPT:http-user-agent=Test\nhttps://example.org/live.m3u8", playlist)

    def test_updates_url_after_source_changes_name_and_group(self):
        config = {"groups": ["Моё"], "selected": [{"key": sample()[0]["key"], "group": "Моё"}]}
        playlist, missing = render_playlist(config, sample("News", "Other", "updated.m3u8"))
        self.assertEqual(missing, 0)
        self.assertIn("https://example.org/updated.m3u8", playlist)

    def test_manual_url_and_duplicate_stream(self):
        selected = {"key": sample()[0]["key"], "group": "Моё", "url": "https://example.org/override"}
        playlist, missing = render_playlist({"groups": ["Моё"], "selected": [selected, selected]}, [])
        self.assertEqual(missing, 0)
        self.assertEqual(playlist.count(selected["url"]), 1)

    def test_cache_on_source_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            channels = sample()
            (root / "catalog.json").write_text(json.dumps(channels))
            (root / "config.json").write_text(json.dumps({
                "sources": [{"id": "ua"}, {"id": "ru"}], "groups": [], "selected": [],
                "syncRequest": "request-1"}))
            with patch("sync.fetch_source", side_effect=OSError):
                main(root)
            self.assertEqual(json.loads((root / "catalog.json").read_text()), channels)
            status = json.loads((root / "status.json").read_text())
            self.assertEqual(status["syncRequest"], "request-1")
            self.assertEqual(status["sources"], {"ua": "cached", "ru": "unavailable"})

    def test_custom_logo_replaces_source_and_rejects_invalid_url(self):
        channels = sample()
        item = {"key": channels[0]["key"], "group": "A", "logo": "https://example.org/custom.png"}
        config = {"groups": ["A"], "selected": [item]}
        playlist, _ = render_playlist(config, channels)
        self.assertIn('tvg-logo="https://example.org/custom.png"', playlist)
        self.assertEqual(playlist.count("tvg-logo="), 1)
        item["logo"] = 'https://example.org/oops"'
        playlist, _ = render_playlist(config, channels)
        self.assertIn('tvg-logo="https://example.org/a,b"', playlist)

    def test_relative_source_logo(self):
        channels = parse('#EXTM3U\n#EXTINF:-1 tvg-logo="../icons/a.png",Test\nlive.m3u8',
                         "x", "https://example.org/tv/list.m3u")
        self.assertIn('tvg-logo="https://example.org/icons/a.png"', channels[0]["meta"])
        self.assertEqual(channels[0]["url"], "https://example.org/tv/live.m3u8")

    def test_missing_and_empty(self):
        playlist, missing = render_playlist(
            {"groups": ["A"], "selected": [{"key": "gone", "group": "A"}]}, [])
        self.assertEqual((playlist, missing), ("#EXTM3U\n", 1))
