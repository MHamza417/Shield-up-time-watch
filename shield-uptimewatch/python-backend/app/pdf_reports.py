from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    Image,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


def _text(value: object | None) -> str:
    return escape(str(value)) if value is not None else "Not available"


def _recommendations(payload: dict) -> list[str]:
    results = payload["results"]
    recommendations: list[str] = []
    ssl_score = payload.get("ssl_score")
    header_score = payload.get("security_headers_score")
    performance_score = payload.get("performance_score")

    if performance_score is not None and performance_score < 90:
        opportunities = (results.get("lighthouse") or {}).get("opportunities", [])
        if opportunities:
            recommendations.extend(
                f"Performance: {item['title']}"
                for item in opportunities[:3]
                if item.get("title")
            )
        else:
            recommendations.append(
                "Review Lighthouse performance opportunities and optimize loading time."
            )
    if ssl_score is not None and ssl_score < 100:
        recommendations.append(
            "Move the website to valid HTTPS and keep its TLS certificate renewed."
        )
    if header_score is not None and header_score < 100:
        missing = [
            name
            for name, check in results.get("security_headers", {}).items()
            if isinstance(check, dict) and check.get("pass") is False
        ]
        if missing:
            recommendations.append(
                "Add or strengthen these security headers: " + ", ".join(missing) + "."
            )
        else:
            recommendations.append(
                "Review the security-header findings and add any applicable missing policies."
            )
    if not recommendations:
        recommendations.append(
            "Maintain the current configuration and review the next scheduled audit."
        )
    return recommendations


def build_audit_pdf(payload: dict) -> bytes:
    buffer = BytesIO()
    brand = payload["branding"]
    results = payload["results"]
    brand_color = colors.HexColor(brand["primary_color"])
    styles = getSampleStyleSheet()
    styles.add(
        ParagraphStyle(
            name="BrandTitle",
            parent=styles["Title"],
            textColor=brand_color,
            fontSize=20,
            leading=24,
            spaceAfter=8,
        )
    )
    styles.add(
        ParagraphStyle(
            name="SectionHeading",
            parent=styles["Heading2"],
            textColor=brand_color,
            fontSize=12,
            leading=15,
            spaceBefore=8,
            spaceAfter=5,
        )
    )
    styles.add(
        ParagraphStyle(
            name="CenteredScore",
            parent=styles["Heading1"],
            alignment=TA_CENTER,
            textColor=brand_color,
            fontSize=24,
            leading=28,
        )
    )
    story = []
    logo_data = brand.get("logo_data")
    if logo_data:
        logo = Image(BytesIO(bytes(logo_data)))
        logo._restrictSize(45 * mm, 22 * mm)
        story.append(logo)
        story.append(Spacer(1, 4 * mm))

    story.append(Paragraph(_text(brand["company_name"]), styles["BrandTitle"]))
    story.append(Paragraph("Website Audit Report", styles["Heading1"]))
    story.append(Spacer(1, 3 * mm))
    metadata = [
        ["Client", _text(payload.get("client_name"))],
        ["Website", _text(payload.get("site_name"))],
        ["URL", _text(payload.get("url"))],
        ["Audit date", _text(payload.get("audited_at"))],
    ]
    metadata_table = Table(metadata, colWidths=[32 * mm, 145 * mm])
    metadata_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), brand_color),
                ("TEXTCOLOR", (0, 0), (0, -1), colors.white),
                ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CBD5E1")),
                ("LEFTPADDING", (0, 0), (-1, -1), 7),
                ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(metadata_table)
    story.append(Paragraph("Overall score", styles["SectionHeading"]))
    overall = payload.get("overall_score")
    grade = payload.get("grade") or "—"
    score_text = f"{overall}/100 · Grade {grade}" if overall is not None else "Not available"
    score_table = Table([[Paragraph(_text(score_text), styles["CenteredScore"])]], colWidths=[177 * mm])
    score_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F1F5F9")),
                ("BOX", (0, 0), (-1, -1), 1, brand_color),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(score_table)
    story.append(
        Paragraph(
            "Performance: "
            f"{_text(payload.get('performance_score'))} · Security: "
            f"{_text(payload.get('security_score'))} · SSL: "
            f"{_text(payload.get('ssl_score'))} · Headers: "
            f"{_text(payload.get('security_headers_score'))}",
            styles["BodyText"],
        )
    )

    lighthouse = results.get("lighthouse") or {}
    story.append(Paragraph("Lighthouse performance", styles["SectionHeading"]))
    if lighthouse.get("error"):
        story.append(Paragraph(_text(lighthouse["error"]), styles["BodyText"]))
    else:
        metrics = lighthouse.get("metrics") or {}
        metric_rows = [["Metric", "Result"]]
        metric_rows.extend(
            [
                _text(metric.get("title", metric_id)),
                _text(metric.get("display_value")),
            ]
            for metric_id, metric in metrics.items()
        )
        if len(metric_rows) == 1:
            metric_rows.append(["Metrics", "Not available"])
        metric_table = Table(metric_rows, colWidths=[115 * mm, 62 * mm], repeatRows=1)
        metric_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), brand_color),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CBD5E1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ]
            )
        )
        story.append(metric_table)

    story.append(Paragraph("Security findings", styles["SectionHeading"]))
    security_rows = [["Check", "Finding"]]
    ssl = results.get("ssl") or {}
    ssl_description = (
        "Not checked (HTTP site)"
        if ssl.get("checked") is False
        else "Valid"
        if ssl.get("valid") is True
        else "Invalid or unavailable"
    )
    if ssl.get("days_remaining") is not None:
        ssl_description += f" · {ssl['days_remaining']} days remaining"
    security_rows.append(["TLS certificate", _text(ssl_description)])
    for name, check in (results.get("security_headers") or {}).items():
        if not isinstance(check, dict):
            continue
        if check.get("pass") is None:
            finding = "Not applicable"
        elif check["pass"]:
            finding = "Present"
        else:
            finding = "Missing or needs attention"
        security_rows.append([_text(name), _text(finding)])
    security_table = Table(security_rows, colWidths=[75 * mm, 102 * mm], repeatRows=1)
    security_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), brand_color),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CBD5E1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(security_table)

    trend = payload.get("trend_summary") or {}
    story.append(Paragraph("Trend summary", styles["SectionHeading"]))
    if trend.get("previous_month"):
        story.append(
            Paragraph(
                f"Compared with {escape(trend['previous_month'])}: "
                f"overall {_text(trend.get('overall_change'))} pts; "
                f"performance {_text(trend.get('performance_change'))} pts; "
                f"security {_text(trend.get('security_change'))} pts.",
                styles["BodyText"],
            )
        )
    else:
        story.append(
            Paragraph("No scored audit is available for the previous month.", styles["BodyText"])
        )

    story.append(Paragraph("Recommendations", styles["SectionHeading"]))
    story.extend(
        Paragraph(f"- {_text(recommendation)}", styles["BodyText"])
        for recommendation in _recommendations(payload)
    )

    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=16 * mm,
        leftMargin=16 * mm,
        topMargin=16 * mm,
        bottomMargin=16 * mm,
        title=f"{brand['company_name']} audit report",
        author=brand["company_name"],
    )
    doc.build(story)
    return buffer.getvalue()
