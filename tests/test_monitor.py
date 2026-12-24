from decimal import Decimal as D
from pathlib import Path

import pytest
import requests

from monitor import emailer, extract, main
from monitor.calc import convert, mur_to_inr

PAGE = (Path(__file__).parent / "fixtures" / "sbi_page.html").read_text()


def page(bid, offer):
    return PAGE.replace("<td>0.567</td><td>0.5906</td>", f"<td>{bid}</td><td>{offer}</td>")


def test_extracts_inr_row():
    assert extract.parse_rates(PAGE) == (D("0.567"), D("0.5906"))


def test_header_without_blank_first_cell():
    assert extract.parse_rates(PAGE.replace("<th></th>", "")) == (D("0.567"), D("0.5906"))


def test_non_table_layout():
    html = ("<div>Bid Rate</div><div>Offer Rate</div>"
            "<div>Indian Rupee (INR) / Mauritian Rupee</div><div>0.4789</div><div>0.5505</div>")
    assert extract.parse_rates(html) == (D("0.4789"), D("0.5505"))


@pytest.mark.parametrize("html", [
    "<html>Site under maintenance</html>",
    page("0.5906", "0.567"),                      # columns swapped
    page("-", "-"),                               # no numbers
    page("56.7", "59.06"),                        # quoted per 100
    PAGE.replace("Bid Rate", "X").replace("Offer Rate", "Y"),
    PAGE + page("0.50", "0.52"),                  # two different INR rows
])
def test_refuses_to_guess(html):
    with pytest.raises(extract.ExtractionError):
        extract.parse_rates(html)


def test_uses_offer_not_bid():
    assert mur_to_inr("0.5505") == D("1.8165")
    assert convert(10000, "0.5505") == D("18165.30")


def test_never_rounds_up_into_a_target():
    assert mur_to_inr("0.54055") < D("1.85")


class Down:
    headers = {}

    def get(self, *args, **kwargs):
        raise requests.ConnectionError()


def test_site_down_retries_then_errors():
    pauses = []
    with pytest.raises(extract.ExtractionError):
        extract.fetch_page(Down(), sleep=pauses.append)
    assert pauses == [5, 10]


def test_large_move_needs_matching_second_read():
    reads = iter([page("0.50", "0.52"), page("0.567", "0.5906")])
    with pytest.raises(extract.ExtractionError):
        main.read_verified_rates(D("0.5906"), lambda: next(reads), sleep_seconds=0)


def test_email_content_and_smtp_settings():
    log = {}

    class FakeSMTP:
        def __init__(self, host, port, **kwargs):
            log["server"] = (host, port)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def login(self, user, password):
            log["password"] = password

        def send_message(self, message):
            log["message"] = message

    from datetime import datetime, timezone
    message = emailer.build_alert("a@x.com", "b@x.com", bid=D("0.50"), offer=D("0.5256"),
                                  rate=D("1.9025"), previous=D("1.8165"),
                                  targets=[D("1.90"), D("1.85")], when=datetime.now(timezone.utc))
    emailer.send(message, "a@x.com", "abcd efgh ijkl mnop", smtp_class=FakeSMTP)
    body = log["message"].get_content()
    assert log["server"] == ("smtp.gmail.com", 465)
    assert log["password"] == "abcdefghijklmnop"
    assert log["message"]["Subject"] == emailer.SUBJECT
    for expected in ("1.8500, 1.9000", "1.8165", "0.5256", "INR 1,902.58", "INR 19,025.87",
                     extract.SOURCE_URL):
        assert expected in body
