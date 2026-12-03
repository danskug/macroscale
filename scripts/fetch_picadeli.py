#!/usr/bin/env python3
"""Fetch official Picadeli Finland salad bar nutrition & Nutri-Score catalog."""

from __future__ import annotations

import concurrent.futures
import datetime
import html as html_lib
import json
import pathlib
import re
import urllib.request

SITEMAP_URL = "https://www.picadeli.fi/sitemap.xml"
BASE_URL = "https://www.picadeli.fi"
OUT_PATH = pathlib.Path(__file__).resolve().parent.parent / "picadeli.json"
HEADERS = {"User-Agent": "Mozilla/5.0"}


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read().decode("utf-8", "ignore")


def normalize_name(raw: str) -> str:
    s = html_lib.unescape(re.sub(r"\s+", " ", raw or "")).strip()
    if s.endswith("| Picadeli"):
        s = s[: -len("| Picadeli")].strip()
    if s and s.isupper():
        s = s[0] + s[1:].lower()
    return s


def parse_num(raw: str) -> float:
    cleaned = re.sub(r"[<>~]", "", raw or "").replace(",", ".").strip()
    m = re.search(r"\d+(?:\.\d+)?", cleaned)
    return float(m.group(0)) if m else 0.0


def parse_product(url: str) -> dict | None:
    slug = url.rstrip("/").split("/")[-1]
    id_match = re.match(r"^(\d+)-", slug)
    if not id_match:
        return None
    pid = id_match.group(1)

    page = fetch_text(url)

    title_m = re.search(r"<title>(.*?)</title>", page, re.S | re.I)
    name = normalize_name(title_m.group(1) if title_m else slug)

    h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", page, re.S | re.I)
    alias_raw = re.sub(r"<[^>]+>", "", h1_m.group(1)) if h1_m else ""
    alias = html_lib.unescape(re.sub(r"\s+", " ", alias_raw)).strip()

    ns_m = re.search(r"nutriscore--([A-E])", page, re.I)
    nutriscore = ns_m.group(1).lower() if ns_m else ""

    img_m = re.search(r'<img[^>]+src="([^"]*/product_img/[^"]+)"', page, re.I)
    image_url = (BASE_URL + img_m.group(1)) if img_m else ""
    if image_url.startswith(BASE_URL + "http"):
        image_url = img_m.group(1)

    # Extract nutrition items from bumblebee-data-item blocks
    blocks = re.findall(
        r'<div[^>]*class="[^"]*bumblebee-data-item[^"]*"[^>]*>\s*'
        r'<div[^>]*class="[^"]*bumblebee-data-item__title[^"]*"[^>]*>(.*?)</div>\s*'
        r'<div[^>]*class="[^"]*bumblebee-data-item__value[^"]*"[^>]*>(.*?)</div>',
        page,
        re.S | re.I,
    )

    nutri = {"kcal": 0, "protein": 0.0, "carbs": 0.0, "fat": 0.0, "fiber": 0.0}
    for title_html, val_html in blocks:
        label = html_lib.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", title_html))).strip().lower()
        val_txt = html_lib.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", val_html))).strip().lower()
        if label == "energia":
            if "kcal" in val_txt:
                nutri["kcal"] = int(round(parse_num(val_txt)))
        elif label == "rasva":
            nutri["fat"] = round(parse_num(val_txt), 1)
        elif label == "hiilihydraattia":
            nutri["carbs"] = round(parse_num(val_txt), 1)
        elif label == "proteiinia":
            nutri["protein"] = round(parse_num(val_txt), 1)
        elif label in ("ravintokuitua", "kuitua"):
            nutri["fiber"] = round(parse_num(val_txt), 1)

    item = {
        "id": pid,
        "name": name,
        "kcal": nutri["kcal"],
        "protein": nutri["protein"],
        "carbs": nutri["carbs"],
        "fat": nutri["fat"],
        "fiber": nutri["fiber"],
        "nutriscore": nutriscore,
        "imageUrl": image_url,
    }
    if alias and alias.lower() != name.lower():
        item["alias"] = alias
    return item


def main():
    sitemap = fetch_text(SITEMAP_URL)
    urls = sorted(set(re.findall(r"<loc>(https://www\.picadeli\.fi/fi/valikoima/\d+-[^<]+)</loc>", sitemap)))
    print(f"Found {len(urls)} Picadeli Finland product URLs")

    items = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(parse_product, urls):
            if res:
                items.append(res)

    items.sort(key=lambda x: int(x["id"]))
    payload = {
        "source": "picadeli.fi",
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "items": items,
    }
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {len(items)} items ({OUT_PATH.stat().st_size} bytes) to {OUT_PATH}")


if __name__ == "__main__":
    main()
