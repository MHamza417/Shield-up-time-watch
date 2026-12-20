import pytest

from app.scoring import score_audit
from app.scoring_constants import (
    PERFORMANCE_WEIGHT,
    SECURITY_HEADERS_WEIGHT,
    SSL_WEIGHT,
)


def test_score_combines_performance_ssl_and_applicable_headers():
    scores = score_audit(
        {
            "lighthouse": {"score": 80},
            "ssl": {"checked": True, "valid": True},
            "security_headers": {
                "content-security-policy": {"pass": True},
                "referrer-policy": {"pass": False},
                "strict-transport-security": {"pass": None},
            },
        }
    )

    assert scores == {
        "overall_score": 77,
        "performance_score": 80,
        "security_score": 75,
        "ssl_score": 100,
        "security_headers_score": 50,
        "grade": "C",
    }


def test_missing_lighthouse_score_keeps_components_but_marks_overall_incomplete():
    scores = score_audit(
        {
            "lighthouse": {"score": None, "error": "Engine unavailable"},
            "ssl": {"checked": True, "valid": False},
            "security_headers": {"csp": {"pass": True}},
        }
    )

    assert scores["overall_score"] is None
    assert scores["grade"] is None
    assert scores["security_score"] == 50
    assert scores["performance_score"] is None


def test_http_site_receives_zero_ssl_component_and_scores_within_bounds():
    scores = score_audit(
        {
            "lighthouse": {"score": 100},
            "ssl": {"checked": False, "valid": None},
            "security_headers": {"csp": {"pass": True}},
        }
    )

    assert scores["ssl_score"] == 0
    assert scores["overall_score"] == 70
    assert scores["grade"] == "C"


def test_configured_weights_sum_to_one():
    assert PERFORMANCE_WEIGHT + SSL_WEIGHT + SECURITY_HEADERS_WEIGHT == pytest.approx(1.0)
