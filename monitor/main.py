"""One monitoring run.  Usage:

  python -m monitor.main                 normal scheduled check
  python -m monitor.main --check-only    test extraction only (no database, no email)
  python -m monitor.main --test-email    send one test email
  python -m monitor.main --manual 0.5670 0.5906   store rates you read yourself (never alerts)
"""
import argparse
import os
import sys
import uuid
from datetime import datetime, timezone
from decimal import Decimal

from . import emailer, extract
from .calc import mur_to_inr
from .db import Database

# A bigger move than this is re-downloaded and must match before it is accepted.
CONFIRM_MOVE = Decimal("0.02")


def env(name):
    value = os.environ.get(name, "").strip()
    if not value:
        sys.exit(f"Missing environment variable {name}")
    return value


def read_verified_rates(last_offer, fetch, sleep_seconds=20):
    bid, offer = extract.parse_rates(fetch())
    if last_offer and abs(offer - last_offer) / last_offer > CONFIRM_MOVE:
        import time

        time.sleep(sleep_seconds)
        if extract.parse_rates(fetch()) != (bid, offer):
            raise extract.ExtractionError("Large rate change did not match on a second read")
    return bid, offer


def send_pending(db, rate_row, previous, mail, send=emailer.send):
    """Email every pending alert that the current verified rate still satisfies.

    All crossed targets go in one email. Failures stay pending for the next run.
    """
    rate = Decimal(str(rate_row["mur_to_inr"]))
    pending = db.rpc("claim_alerts", p_rate=float(rate))
    if not pending:
        return 0
    targets = [Decimal(str(a["target_rate"])) for a in pending]
    ids = [a["id"] for a in pending]
    try:
        message = emailer.build_alert(
            mail["username"],
            mail["recipient"],
            bid=Decimal(str(rate_row["bid"])),
            offer=Decimal(str(rate_row["offer"])),
            rate=rate,
            previous=previous,
            targets=targets,
            when=datetime.now(timezone.utc),
        )
        send(message, mail["username"], mail["password"])
    except Exception as exc:  # never print the exception text: it may contain addresses
        db.rpc("finish_alerts", p_ids=ids, p_ok=False, p_error=type(exc).__name__)
        raise RuntimeError(f"Email delivery failed ({type(exc).__name__})") from None
    db.rpc("finish_alerts", p_ids=ids, p_ok=True, p_error=None)
    return len(ids)


def run(db, mail, fetch=extract.fetch_page, send=emailer.send):
    owner = str(uuid.uuid4())
    if not db.rpc("acquire_lock", p_owner=owner, p_seconds=600):
        print("Another run holds the lock; nothing to do.")
        return 0
    try:
        latest = db.select("exchange_rates", source="eq.sbi_website", order="recorded_at.desc", limit=1)
        last_offer = Decimal(str(latest[0]["offer"])) if latest else None
        try:
            bid, offer = read_verified_rates(last_offer, fetch)
        except extract.ExtractionError as exc:
            db.rpc("log_run", p_status="error", p_message=str(exc))
            print(f"ERROR: {exc}")
            return 1

        rate = mur_to_inr(offer)
        result = db.rpc(
            "record_rate",
            p_bid=float(bid),
            p_offer=float(offer),
            p_rate=float(rate),
            p_source="sbi_website",
        )
        previous = result.get("previous_rate")
        previous = Decimal(str(previous)) if previous is not None else None
        db.rpc("evaluate_targets", p_rate_id=result["id"], p_rate=float(rate))
        status = "changed" if result["changed"] else "unchanged"
        try:
            row = {"bid": bid, "offer": offer, "mur_to_inr": rate}
            sent = send_pending(db, row, previous, mail, send)
        except RuntimeError as exc:
            db.rpc("log_run", p_status="email_error", p_message=str(exc))
            print(f"ERROR: {exc}")
            return 1
        db.rpc("log_run", p_status=status, p_message=f"1 MUR = {rate} INR; alerts sent: {sent}")
        print(f"BID {bid}  OFFER {offer}  1 MUR = {rate} INR  ({status}; alerts sent: {sent})")
        return 0
    finally:
        db.rpc("release_lock", p_owner=owner)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--test-email", action="store_true")
    parser.add_argument("--manual", nargs=2, metavar=("BID", "OFFER"))
    args = parser.parse_args(argv)

    if args.check_only:
        try:
            html = extract.fetch_page()
            with open("sbi-page.html", "w", encoding="utf-8") as handle:
                handle.write(html)
            bid, offer = extract.parse_rates(html)
        except extract.ExtractionError as exc:
            print(f"EXTRACTION FAILED: {exc}")
            return 1
        print(f"EXTRACTION OK: BID {bid}  OFFER {offer}  1 MUR = {mur_to_inr(offer)} INR")
        print("Compare these with https://mu.statebank/exchange-rate in your browser.")
        return 0

    if args.test_email:
        user = env("MAIL_USERNAME")
        emailer.send(emailer.build_test(user, env("ALERT_EMAIL")), user, env("MAIL_PASSWORD"))
        print("Test email sent. Check the inbox and the spam folder.")
        return 0

    db = Database(env("SUPABASE_URL"), env("SUPABASE_SECRET_KEY"))

    if args.manual:
        bid, offer = (Decimal(v) for v in args.manual)
        extract.validate(bid, offer)
        db.rpc(
            "record_rate",
            p_bid=float(bid),
            p_offer=float(offer),
            p_rate=float(mur_to_inr(offer)),
            p_source="manual",
        )
        db.rpc("log_run", p_status="manual", p_message=f"Manual entry BID {bid} OFFER {offer}")
        print("Stored as a MANUAL entry. No alerts are sent for manual entries.")
        return 0

    mail = {
        "username": env("MAIL_USERNAME"),
        "password": env("MAIL_PASSWORD"),
        "recipient": env("ALERT_EMAIL"),
    }
    return run(db, mail)


if __name__ == "__main__":
    sys.exit(main())
