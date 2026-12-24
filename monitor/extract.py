"""Read the INR BID and OFFER rates from SBI (Mauritius) Ltd's public rate page.

The extractor refuses to guess: if anything looks different from what it
expects, it raises ExtractionError and nothing is saved or alerted.
"""
import re
import time
from decimal import Decimal
from urllib import robotparser

import requests
from bs4 import BeautifulSoup

SOURCE_URL = "https://mu.statebank/exchange-rate"
ROBOTS_URL = "https://mu.statebank/robots.txt"
USER_AGENT = "SBI-MUR-INR-personal-monitor/1.0 (+personal, non-commercial; 1 page per 15 min)"

# Sanity bounds for "MUR per 1 INR". Wide on purpose; they only catch garbage.
MIN_RATE, MAX_RATE = Decimal("0.20"), Decimal("2.00")
MAX_SPREAD = Decimal("0.15")  # OFFER may not exceed BID by more than 15 %

NUMBER = re.compile(r"^\d+(\.\d+)?$")
INR_LABEL = re.compile(r"indian\s+rupee|\bINR\b", re.I)


class ExtractionError(Exception):
    """The page could not be read or did not look as expected."""


def _clean(text: str) -> str:
    return " ".join(text.replace("\xa0", " ").split())


def _bid_before_offer(text: str) -> bool:
    low = text.lower()
    bid, offer = low.find("bid"), low.find("offer")
    return 0 <= bid < offer


def _from_tables(soup) -> set:
    found = set()
    for table in soup.find_all("table"):
        if table.find("table"):
            continue  # only look at innermost tables
        rows = [
            [_clean(c.get_text(" ")) for c in tr.find_all(["th", "td"])]
            for tr in table.find_all("tr")
        ]
        header_seen = False
        for cells in rows:
            if _bid_before_offer(" ".join(cells)):
                header_seen = True
                continue
            if header_seen and cells and INR_LABEL.search(cells[0]):
                numbers = [c for c in cells[1:] if NUMBER.match(c)]
                if len(numbers) == 2:
                    found.add((Decimal(numbers[0]), Decimal(numbers[1])))
    return found


def _from_text(soup) -> set:
    """Fallback if SBI replaces the <table> with other markup."""
    lines = [_clean(s) for s in soup.stripped_strings]
    lines = [s for s in lines if s]
    found = set()
    for i, line in enumerate(lines):
        if not (INR_LABEL.search(line) and "mauritian" in line.lower()):
            continue
        if not _bid_before_offer(" ".join(lines[:i])):
            continue
        following = lines[i + 1 : i + 4]
        if len(following) >= 2 and NUMBER.match(following[0]) and NUMBER.match(following[1]):
            if len(following) == 3 and NUMBER.match(following[2]):
                continue  # three numbers: columns are ambiguous
            found.add((Decimal(following[0]), Decimal(following[1])))
    return found


def validate(bid: Decimal, offer: Decimal) -> None:
    for name, value in (("BID", bid), ("OFFER", offer)):
        if not MIN_RATE <= value <= MAX_RATE:
            raise ExtractionError(f"INR {name} {value} is outside the plausible range")
    if offer <= bid:
        raise ExtractionError(f"OFFER {offer} is not above BID {bid}; columns may have moved")
    if (offer - bid) / bid > MAX_SPREAD:
        raise ExtractionError(f"Spread between BID {bid} and OFFER {offer} is implausibly wide")


def parse_rates(html: str):
    """Return (bid, offer) as Decimals, or raise ExtractionError."""
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    found = _from_tables(soup) or _from_text(soup)
    if not found:
        raise ExtractionError("No INR row with Bid and Offer values was found on the page")
    if len(found) > 1:
        raise ExtractionError(f"Conflicting INR rows on the page: {sorted(found)}")
    bid, offer = found.pop()
    validate(bid, offer)
    return bid, offer


def check_robots(session) -> None:
    try:
        response = session.get(ROBOTS_URL, timeout=15)
    except requests.RequestException:
        return  # robots.txt unreachable; the page request will report site problems
    if response.status_code != 200:
        return
    parser = robotparser.RobotFileParser()
    parser.parse(response.text.splitlines())
    if not parser.can_fetch(USER_AGENT, SOURCE_URL):
        raise ExtractionError("SBI's robots.txt disallows automated access; stopping")


def fetch_page(session=None, attempts=3, sleep=time.sleep) -> str:
    """Download the page, retrying temporary failures with a growing pause."""
    session = session or requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Cache-Control": "no-cache"})
    check_robots(session)
    last_error = "unknown error"
    for attempt in range(1, attempts + 1):
        try:
            response = session.get(SOURCE_URL, timeout=30)
            if response.status_code == 200:
                if not response.url.startswith("https://mu.statebank/"):
                    raise ExtractionError(f"Redirected away from SBI Mauritius: {response.url}")
                return response.text
            last_error = f"HTTP {response.status_code}"
            if response.status_code in (401, 403, 404):
                break  # blocked or moved: retrying will not help
        except requests.RequestException as exc:
            last_error = type(exc).__name__
        if attempt < attempts:
            sleep(5 * attempt)
    raise ExtractionError(f"Could not download the SBI page ({last_error})")
