"""Conversion maths. SBI quotes MUR per 1 INR, so buying INR uses the OFFER rate."""
from decimal import Decimal, ROUND_DOWN

FOUR = Decimal("0.0001")


def mur_to_inr(offer) -> Decimal:
    """INR received for 1 MUR = 1 / OFFER.

    Rounded DOWN to 4 decimals so a target is never reported as reached early.
    """
    offer = Decimal(str(offer))
    if offer <= 0:
        raise ValueError("OFFER rate must be positive")
    return (Decimal(1) / offer).quantize(FOUR, rounding=ROUND_DOWN)


def convert(mur, offer) -> Decimal:
    """INR for any MUR amount, computed from OFFER directly to avoid rounding drift."""
    mur = Decimal(str(mur))
    offer = Decimal(str(offer))
    if mur < 0 or offer <= 0:
        raise ValueError("amount must be >= 0 and OFFER > 0")
    return (mur / offer).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
