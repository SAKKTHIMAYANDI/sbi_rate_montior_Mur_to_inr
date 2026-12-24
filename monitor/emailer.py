"""Gmail delivery over SSL (smtp.gmail.com:465) using an App Password."""
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

from .calc import convert
from .extract import SOURCE_URL

SUBJECT = "SBI Mauritius MUR to INR Rate Alert - Target Reached!"
MAURITIUS = timezone(timedelta(hours=4))


def build_alert(sender, recipient, *, bid, offer, rate, previous, targets, when: datetime):
    listed = ", ".join(f"{t:.4f}" for t in sorted(targets))
    previous_text = f"{previous:.4f} INR" if previous is not None else "none (first record)"
    body = f"""Target reached: 1 MUR = {listed} INR

Current rate:        1 MUR = {rate:.4f} INR
Previous rate:       {previous_text}
SBI INR BID:         {bid} MUR
SBI INR OFFER:       {offer} MUR
Calculation:         1 / {offer} = {rate:.4f}

1,000 MUR  is about INR {convert(1000, offer):,.2f}
10,000 MUR is about INR {convert(10000, offer):,.2f}

Checked: {when.astimezone(MAURITIUS):%d %b %Y %H:%M} (Mauritius time)
Source:  {SOURCE_URL}

This rate is indicative only. Confirm the actual rate, charges and timing
with SBI (Mauritius) before you exchange money.
"""
    return _message(sender, recipient, SUBJECT, body)


def build_test(sender, recipient):
    return _message(
        sender,
        recipient,
        "SBI Rate Monitor - test email",
        "Gmail is configured correctly. This is a test, not a rate alert.\n",
    )


def _message(sender, recipient, subject, body):
    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    return message


def send(message, username, password, smtp_class=smtplib.SMTP_SSL):
    with smtp_class("smtp.gmail.com", 465, context=ssl.create_default_context(), timeout=30) as smtp:
        smtp.login(username, password.replace(" ", ""))  # Google shows it in groups of 4
        smtp.send_message(message)
