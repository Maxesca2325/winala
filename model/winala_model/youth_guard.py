"""Youth/reserve guard (Maxime, 2026-12-29): no U18/U19/U21, reserve or
youth-league match ever enters Winala, even if a source changes. The
pipeline already only reads senior leagues by exact name and exact team
matching rejects unknown teams; this is defence in depth at entry.
Spanish B teams in LaLiga 2 (Real Sociedad B, Celta Vigo B) are senior
second-division teams and stay: never reject on a lone "B", and Serie B
is a senior league."""
from __future__ import annotations

import re
import unicodedata

_YOUTH = re.compile(
    r"(\bu\s?-?(15|16|17|18|19|20|21|23)\b"
    r"|\byouth\b|\bprimavera\b|\breserve?s?\b|\bjuniors?\b"
    r"|\bmoins de (15|16|17|18|19|20|21)\b"
    r"|\bunder\s?-?(15|16|17|18|19|20|21|23)\b)")


def _norm(text: str | None) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    return " ".join(text.lower().split())


def youth_reason(*names: str | None) -> str | None:
    """Reason string if any league/team name is youth/reserve, else None."""
    for name in names:
        m = _YOUTH.search(_norm(name))
        if m:
            return f"match jeunes/réserve rejeté ({name!r} : {m.group(0)!r})"
    return None
