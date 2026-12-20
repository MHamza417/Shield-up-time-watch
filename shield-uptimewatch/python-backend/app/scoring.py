from math import floor
from typing import Any

from app.scoring_constants import (
    GRADE_THRESHOLDS,
    PERFORMANCE_WEIGHT,
    SECURITY_HEADERS_WEIGHT,
    SSL_WEIGHT,
)


def _rounded_score(value: float) -> int:
    return max(0, min(100, floor(value + 0.5)))


def _grade(score: int | None) -> str | None:
    if score is None:
        return None
    return next(grade for minimum, grade in GRADE_THRESHOLDS if score >= minimum)


def _performance_score(results: dict[str, Any]) -> int | None:
    lighthouse = results.get("lighthouse")
    score = lighthouse.get("score") if isinstance(lighthouse, dict) else None
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return None
    return _rounded_score(score)


def _ssl_score(results: dict[str, Any]) -> int | None:
    ssl_result = results.get("ssl")
    if not isinstance(ssl_result, dict):
        return None
    if ssl_result.get("checked") is False:
        return 0
    if ssl_result.get("valid") is True:
        return 100
    if ssl_result.get("valid") is False:
        return 0
    return None


def _headers_score(results: dict[str, Any]) -> int | None:
    headers = results.get("security_headers")
    if not isinstance(headers, dict):
        return None
    checks = [
        check.get("pass")
        for check in headers.values()
        if isinstance(check, dict) and isinstance(check.get("pass"), bool)
    ]
    if not checks:
        return None
    return _rounded_score(sum(checks) * 100 / len(checks))


def score_audit(results: dict[str, Any]) -> dict[str, int | str | None]:
    performance = _performance_score(results)
    ssl = _ssl_score(results)
    headers = _headers_score(results)
    security = (
        _rounded_score((ssl + headers) / 2)
        if ssl is not None and headers is not None
        else None
    )
    overall = (
        _rounded_score(
            performance * PERFORMANCE_WEIGHT
            + ssl * SSL_WEIGHT
            + headers * SECURITY_HEADERS_WEIGHT
        )
        if performance is not None and ssl is not None and headers is not None
        else None
    )
    return {
        "overall_score": overall,
        "performance_score": performance,
        "security_score": security,
        "ssl_score": ssl,
        "security_headers_score": headers,
        "grade": _grade(overall),
    }
