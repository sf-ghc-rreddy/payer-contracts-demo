"""Generate FICTIONAL payer-provider contract PDFs for the demo.

Every payer, provider, person, address, TIN and NPI below is invented. Names were chosen
to be unlike real organizations; TINs/NPIs use an obviously fake 00-/000000 pattern.
Rate structures mirror common real-world patterns: percent of Medicare RBRVS, fixed
conversion factor, flat fee schedules, lesser-of clauses, modifier/multiple-procedure
policies, mid-year amendments, a scanned rate letter and a redlined amendment.
"""
import io
import random
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (Frame, PageBreak, PageTemplate, Paragraph, SimpleDocTemplate,
                                Spacer, Table, TableStyle, BaseDocTemplate, FrameBreak)

OUT = Path(__file__).resolve().parent.parent / "contracts"
OUT.mkdir(exist_ok=True)

ss = getSampleStyleSheet()
H1 = ParagraphStyle("h1", parent=ss["Title"], fontSize=15, spaceAfter=10)
H2 = ParagraphStyle("h2", parent=ss["Heading2"], fontSize=11.5, spaceBefore=10, spaceAfter=4)
P = ParagraphStyle("p", parent=ss["BodyText"], fontSize=9.5, leading=12.5, spaceAfter=5)
CELL = ParagraphStyle("cell", parent=P, fontSize=8.5, leading=10, spaceAfter=0)
SMALL = ParagraphStyle("s", parent=P, fontSize=8, textColor=colors.grey)
BANNER = "FICTIONAL DEMO DOCUMENT - NOT A REAL CONTRACT - ALL NAMES AND RATES ARE INVENTED"


def table(rows, widths):
    t = Table(rows, colWidths=widths, repeatRows=1)
    t.setStyle(TableStyle([
        ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5),
        ("FONT", (0, 1), (-1, -1), "Helvetica", 8.5),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EEF3")),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#9AA8B5")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def footer(name):
    def _f(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.drawString(0.75 * inch, 0.5 * inch, f"{name}  |  FICTIONAL DEMO DOCUMENT - NOT A REAL CONTRACT")
        canvas.drawRightString(7.75 * inch, 0.5 * inch, f"Page {doc.page}")
        canvas.restoreState()
    return _f


def build(fname, title, story, path=None):
    doc = SimpleDocTemplate(str(path or OUT / fname), pagesize=letter, leftMargin=0.75 * inch,
                            rightMargin=0.75 * inch, topMargin=0.7 * inch, bottomMargin=0.8 * inch)
    doc.build(story, onFirstPage=footer(title), onLaterPages=footer(title))
    print("wrote", fname)


def boilerplate(payer, product):
    return [
        Paragraph("ARTICLE 1. DEFINITIONS", H2),
        Paragraph(f"1.1 <b>Covered Services</b> means medically necessary health care services furnished by Provider "
                  f"to Members enrolled in the {product} product(s) of {payer}.", P),
        Paragraph("1.2 <b>Clean Claim</b> means a claim submitted on a CMS-1500 or electronic 837P that contains all "
                  "data elements required for adjudication without additional information.", P),
        Paragraph("1.3 <b>Allowed Amount</b> means the maximum amount payable for a Covered Service under this "
                  "Agreement, inclusive of Member cost-sharing.", P),
        Paragraph("ARTICLE 2. CLAIMS SUBMISSION AND PAYMENT", H2),
        Paragraph("2.1 Provider shall submit Clean Claims within the timely filing period stated in the Rate Exhibit. "
                  "Claims received after such period may be denied and Provider shall not bill the Member.", P),
        Paragraph(f"2.2 {payer} shall pay or deny Clean Claims within thirty (30) days of receipt. Interest on late "
                  "payment shall accrue as required by applicable state prompt-pay law.", P),
        Paragraph("2.3 Provider agrees to accept the Allowed Amount as payment in full and shall not balance bill "
                  "Members except for applicable deductibles, copayments and coinsurance.", P),
        Paragraph("ARTICLE 3. TERM AND TERMINATION", H2),
        Paragraph("3.1 This Agreement shall commence on the Effective Date and continue for the Initial Term, renewing "
                  "automatically for successive one (1) year terms unless either party gives one hundred twenty (120) "
                  "days' written notice of non-renewal.", P),
        Paragraph("3.2 Either party may terminate this Agreement for material breach upon sixty (60) days' written "
                  "notice if the breach is not cured within such period.", P),
        Paragraph("ARTICLE 4. GENERAL PROVISIONS", H2),
        Paragraph("4.1 This Agreement, including all Exhibits and Amendments, constitutes the entire agreement of the "
                  "parties. In the event of conflict, an executed Amendment controls over the Agreement and the Rate "
                  "Exhibit for the services and dates of service it addresses.", P),
        Paragraph("4.2 The rates in the Rate Exhibit are confidential and proprietary information of both parties.", P),
    ]


def parties(payer, payer_addr, provider, tin, npi, product, eff, term):
    return [
        Paragraph(f"This Agreement is entered into as of <b>{eff}</b> (the \"Effective Date\") by and between "
                  f"<b>{payer}</b>, {payer_addr} (\"Payer\"), and <b>{provider}</b>, TIN {tin}, Group NPI {npi} "
                  f"(\"Provider\").", P),
        Paragraph(f"<b>Product(s):</b> {product}. <b>Initial Term:</b> {eff} through {term}.", P),
    ]


# ---------------------------------------------------------------- 1. Acmecare commercial PPO (% of Medicare)
def acme_commercial():
    payer = "Acmecare Health Plan, Inc."
    s = [Paragraph("PROFESSIONAL SERVICES PROVIDER AGREEMENT", H1),
         Paragraph("Agreement No. ACM-COM-2026-0417", SMALL)]
    s += parties(payer, "100 Example Plaza, New York, NY 10004", "Velmora Physicians Group, P.C.",
                 "00-0000417", "0000000417", "Commercial PPO and Commercial EPO", "January 1, 2026", "December 31, 2027")
    s += boilerplate(payer, "Commercial PPO and Commercial EPO")
    s += [PageBreak(), Paragraph("EXHIBIT A - PROFESSIONAL RATE EXHIBIT", H1),
          Paragraph("A.1 <b>Service Location.</b> Provider's practice locations are in New York County, New York "
                    "(Medicare locality: Manhattan, NY, locality 01).", P),
          Paragraph("A.2 <b>General Reimbursement.</b> Except as otherwise stated in this Exhibit, the Allowed Amount for "
                    "Covered Services payable under the Medicare Physician Fee Schedule shall be the <b>lesser of</b> "
                    "(i) Provider's billed charges or (ii) <b>one hundred twenty-five percent (125%)</b> of the "
                    "<b>current</b> Medicare Physician Fee Schedule (RBRVS) amount for the Manhattan locality, using the "
                    "non-facility or facility rate as applicable to the place of service.", P),
          Paragraph("A.3 <b>Medicare Schedule Updates.</b> \"Current\" means the Medicare fee schedule in effect on the "
                    "date of service. Payer shall implement CMS updates within sixty (60) days of CMS publication.", P),
          Paragraph("A.4 <b>Fixed Fee Carve-Outs.</b> Notwithstanding A.2, the following services shall be reimbursed at "
                    "the fixed amounts below, subject to the lesser-of provision:", P),
          table([["CPT/HCPCS", "Description", "Allowed Amount"],
                 ["99385", "Preventive visit, new patient, 18-39", "$215.00"],
                 ["99386", "Preventive visit, new patient, 40-64", "$245.00"],
                 ["99395", "Preventive visit, est. patient, 18-39", "$190.00"],
                 ["99396", "Preventive visit, est. patient, 40-64", "$210.00"],
                 ["90471", "Immunization administration, first", "$28.00"]],
                [1.1 * inch, 3.6 * inch, 1.5 * inch]),
          Spacer(1, 6),
          Paragraph("A.5 <b>Laboratory Services.</b> Clinical laboratory services shall be reimbursed at sixty percent "
                    "(60%) of billed charges.", P),
          Paragraph("A.6 <b>Unlisted / Non-RBRVS Codes.</b> Codes without a Medicare RVU shall be reimbursed at fifty "
                    "percent (50%) of billed charges.", P),
          Paragraph("A.7 <b>Annual Escalator.</b> Effective January 1, 2027, the percentage in Section A.2 shall increase "
                    "from 125% to 129%.", P),
          Paragraph("A.8 <b>Timely Filing.</b> 120 days from date of service.", P),
          Paragraph("A.9 <b>Modifiers and Multiple Procedures.</b> When multiple procedures subject to multiple-procedure "
                    "reduction are performed on the same date of service, the procedure with the highest Allowed Amount "
                    "is paid at one hundred percent (100%), and the second and each subsequent procedure at fifty percent "
                    "(50%). Bilateral procedures (modifier 50) are paid at one hundred fifty percent (150%). Assistant at "
                    "surgery (modifiers 80, 82, AS) is paid at sixteen percent (16%), and co-surgeons (modifier 62) at "
                    "sixty-two and one-half percent (62.5%) each, in each case of the applicable Allowed Amount and "
                    "using the Medicare payment policy indicators to determine which services the reductions apply to.", P),
          Spacer(1, 18),
          Paragraph("IN WITNESS WHEREOF the parties have executed this Agreement.  Payer: /s/ Jordan Example, VP Network "
                    "Contracting.  Provider: /s/ Riley Sample, MD, Managing Partner.", P)]
    build("ACM_Commercial_PPO_Velmora_2026.pdf", "ACM-COM-2026-0417", s)


# ---------------------------------------------------------------- 2. Acmecare amendment
def acme_amendment():
    s = [Paragraph("AMENDMENT NO. 1 TO PROFESSIONAL SERVICES PROVIDER AGREEMENT", H1),
         Paragraph("Amends Agreement No. ACM-COM-2026-0417", SMALL),
         Paragraph("This Amendment No. 1 is entered into by Acmecare Health Plan, Inc. (\"Payer\") and Velmora "
                   "Physicians Group, P.C. (\"Provider\") and is effective for dates of service on and after "
                   "<b>July 1, 2026</b>.", P),
         Paragraph("1. <b>Evaluation and Management Rate Increase.</b> Section A.2 of Exhibit A is amended such that, for "
                   "CPT codes <b>99212, 99213, 99214 and 99215</b>, the Allowed Amount shall be the lesser of billed "
                   "charges or <b>one hundred thirty-five percent (135%)</b> of the current Medicare Physician Fee "
                   "Schedule amount for the Manhattan locality.", P),
         Paragraph("2. <b>New Carve-Out.</b> Section A.4 is amended to add: CPT <b>G2211</b> (visit complexity add-on) "
                   "at a fixed Allowed Amount of <b>$22.50</b>.", P),
         Paragraph("3. <b>Preventive Visit Update.</b> The fixed Allowed Amount for CPT 99396 is replaced with "
                   "<b>$225.00</b>.", P),
         Paragraph("4. All other terms of the Agreement remain unchanged. In the event of conflict, this Amendment "
                   "controls for the services and dates of service stated herein.", P),
         Spacer(1, 14),
         Paragraph("Executed June 12, 2026.  Payer: /s/ Jordan Example.  Provider: /s/ Riley Sample, MD.", P)]
    build("ACM_Commercial_PPO_Velmora_Amendment1.pdf", "ACM-COM-2026-0417-A1", s)


# ---------------------------------------------------------------- 3. Zephyrine HMO (fixed conversion factor)
def zephyrine_hmo():
    payer = "Zephyrine Health Partners"
    s = [Paragraph("PARTICIPATING PHYSICIAN GROUP AGREEMENT", H1),
         Paragraph("Contract ID ZHP-HMO-26-1182", SMALL)]
    s += parties(payer, "200 Example Avenue, Suite 900, Los Angeles, CA 90071", "Tessaly Family Medicine, A Medical Corp.",
                 "00-0001182", "0000001182", "Commercial HMO", "March 1, 2026", "February 28, 2029")
    s += boilerplate(payer, "Commercial HMO")
    s += [PageBreak(), Paragraph("SCHEDULE 1 - COMPENSATION", H1),
          Paragraph("S1.1 <b>Methodology.</b> Professional services shall be reimbursed using the Resource-Based "
                    "Relative Value Scale (RBRVS). The Allowed Amount equals the sum of the Medicare work, practice "
                    "expense and malpractice relative value units for the current calendar year, each multiplied by the "
                    "corresponding Geographic Practice Cost Index for Medicare locality 18 (Los Angeles-Long Beach-"
                    "Anaheim), multiplied by a <b>fixed conversion factor of $41.50</b>.", P),
          Paragraph("S1.2 The conversion factor in S1.1 shall <b>not</b> change with Medicare conversion factor updates "
                    "during the Initial Term.", P),
          Paragraph("S1.3 <b>Exceptions.</b> The services below are reimbursed at the fixed fees shown:", P),
          table([["Code", "Description", "Fee"],
                 ["99211", "Office visit, est. patient, minimal", "$31.00"],
                 ["36415", "Routine venipuncture", "$9.00"],
                 ["96372", "Therapeutic injection, SC/IM", "$34.00"],
                 ["93000", "Electrocardiogram, complete", "$26.00"]],
                [1.1 * inch, 3.6 * inch, 1.5 * inch]),
          Spacer(1, 6),
          Paragraph("S1.4 <b>Lesser-of.</b> Payment shall not exceed Provider's billed charges.", P),
          Paragraph("S1.5 <b>Timely Filing.</b> 90 days from date of service.", P),
          Paragraph("S1.6 <b>Multiple Procedures.</b> For procedures subject to multiple-procedure reduction on the same "
                    "date of service: one hundred percent (100%) for the primary procedure, fifty percent (50%) for the "
                    "second procedure, and twenty-five percent (25%) for the third and each subsequent procedure. "
                    "Bilateral procedures (modifier 50) are reimbursed at one hundred fifty percent (150%).", P),
          Spacer(1, 18),
          Paragraph("Executed by: /s/ Morgan Placeholder, Director Provider Contracting, Zephyrine Health Partners; "
                    "/s/ Casey Demo, MD, President, Tessaly Family Medicine.", P)]
    build("ZHP_Commercial_HMO_Tessaly_2026.pdf", "ZHP-HMO-26-1182", s)


def zephyrine_rate_letter():
    """Live-demo document: a rate update letter with a deliberate keying error ($1,850 vs $185)."""
    s = [Paragraph("RATE UPDATE LETTER - AMENDMENT NO. 1", H1),
         Paragraph("Amends Contract ID ZHP-HMO-26-1182", SMALL),
         Paragraph("August 18, 2026", P),
         Paragraph("Tessaly Family Medicine, A Medical Corp.<br/>Attn: Casey Demo, MD", P),
         Paragraph("Re: Participating Physician Group Agreement, Contract ID ZHP-HMO-26-1182", P),
         Paragraph("Dear Dr. Demo: Zephyrine Health Partners is pleased to confirm the following updates to "
                   "Schedule 1 - Compensation, effective for dates of service on and after <b>September 1, 2026</b>:", P),
         table([["Code", "Description", "Fixed Fee"],
                ["99204", "Office visit, new patient, moderate", "$210.00"],
                ["99215", "Office visit, est. patient, high", "$1,850.00"],
                ["G2211", "Visit complexity add-on", "$19.00"]],
               [1.1 * inch, 3.6 * inch, 1.5 * inch]),
         Spacer(1, 6),
         Paragraph("These fixed fees replace the RBRVS fixed conversion factor methodology in Section S1.1 for the codes "
                   "listed only. All other terms of the Agreement remain in full force and effect.", P),
         Spacer(1, 14),
         Paragraph("Sincerely, /s/ Morgan Placeholder, Director Provider Contracting. Acknowledged: /s/ Casey Demo, MD.", P)]
    build("ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf", "ZHP-HMO-26-1182-A1", s)


# ---------------------------------------------------------------- 4. Quillon Medicare Advantage (100% Medicare)
def quillon_ma():
    payer = "Quillon Senior Care Plan (Medicare Advantage)"
    s = [Paragraph("MEDICARE ADVANTAGE PROVIDER PARTICIPATION AGREEMENT", H1),
         Paragraph("Agreement QSC-MA-2026-0093", SMALL)]
    s += parties(payer, "300 Example Street, Austin, TX 78701", "Corvane Internal Medicine Associates, PLLC",
                 "00-0000093", "0000000093", "Medicare Advantage HMO and PPO", "January 1, 2026", "December 31, 2027")
    s += boilerplate(payer, "Medicare Advantage HMO and PPO")
    s += [Paragraph("ARTICLE 5. MEDICARE ADVANTAGE REQUIREMENTS", H2),
          Paragraph("5.1 Provider shall comply with all applicable requirements of 42 CFR Part 422, including record "
                    "retention for ten (10) years and access by CMS and its designees.", P),
          PageBreak(), Paragraph("ATTACHMENT B - MEDICARE ADVANTAGE COMPENSATION", H1),
          Paragraph("B.1 <b>Professional Services.</b> Payer shall reimburse Covered Services at <b>one hundred percent "
                    "(100%)</b> of the Original Medicare allowable under the current Medicare Physician Fee Schedule for "
                    "Medicare locality <b>99 (Rest of Texas)</b>, applying the facility or non-facility rate by place "
                    "of service, less applicable Member cost-sharing.", P),
          Paragraph("B.2 <b>Annual Wellness Visits.</b> HCPCS G0438 and G0439 shall be reimbursed at <b>110%</b> of the "
                    "Medicare allowable.", P),
          Paragraph("B.3 <b>Sequestration.</b> Payments are subject to the same sequestration reduction applied by CMS "
                    "to Original Medicare.", P),
          Paragraph("B.4 <b>Timely Filing.</b> 365 days from date of service.", P),
          Paragraph("B.5 <b>Payment Policies.</b> Multiple procedure, bilateral, assistant-at-surgery and co-surgeon "
                    "payment rules shall follow Original Medicare payment policy.", P),
          Spacer(1, 18),
          Paragraph("Executed: /s/ Avery Fictional, Chief Network Officer; /s/ Taylor Invented, MD, Medical Director.", P)]
    build("QSC_MedicareAdvantage_Corvane_2026.pdf", "QSC-MA-2026-0093", s)


def quillon_scanned_letter():
    """Messy document 1: a faxed/scanned rate letter (image-only PDF, skewed, noisy)."""
    import pypdfium2 as pdfium
    from PIL import Image, ImageFilter
    buf = io.BytesIO()
    s = [Paragraph("AMENDMENT NO. 1 - RATE NOTICE", H1),
         Paragraph("Agreement QSC-MA-2026-0093 / Corvane Internal Medicine Associates, PLLC", P),
         Paragraph("Date: September 2, 2026", P),
         Paragraph("Quillon Senior Care Plan (Medicare Advantage) hereby amends Attachment B, effective for dates of "
                   "service on and after <b>October 1, 2026</b>, to add the following:", P),
         table([["HCPCS", "Service", "Reimbursement"],
                ["99497", "Advance care planning, first 30 min", "115% of Medicare allowable"],
                ["99498", "Advance care planning, each add'l 30 min", "115% of Medicare allowable"]],
               [1.0 * inch, 3.0 * inch, 2.2 * inch]),
         Spacer(1, 8),
         Paragraph("All other terms remain unchanged.", P),
         Spacer(1, 10),
         Paragraph("/s/ Avery Fictional, Chief Network Officer", P),
         Spacer(1, 30),
         Paragraph(BANNER, SMALL)]
    SimpleDocTemplate(buf, pagesize=letter, leftMargin=0.9 * inch, rightMargin=0.9 * inch).build(s)
    page = pdfium.PdfDocument(buf.getvalue())[0]
    img = page.render(scale=150 / 72).to_pil().convert("L")
    rnd = random.Random(7)
    img = img.rotate(1.3, expand=True, fillcolor=255, resample=Image.BICUBIC)
    px = img.load()
    for _ in range(int(img.size[0] * img.size[1] * 0.004)):          # speckle noise
        px[rnd.randrange(img.size[0]), rnd.randrange(img.size[1])] = rnd.choice([0, 90, 160])
    img = img.filter(ImageFilter.GaussianBlur(0.6)).point(lambda v: 255 if v > 200 else v)
    img.convert("RGB").save(OUT / "QSC_MedicareAdvantage_Corvane_ScannedRateNotice_A1.pdf", "PDF", resolution=150)
    print("wrote QSC_MedicareAdvantage_Corvane_ScannedRateNotice_A1.pdf (scanned image)")


# ---------------------------------------------------------------- 5. Orrindale Medicaid MCO (flat fee table)
def orrindale_medicaid():
    payer = "Orrindale Community Health Plan (Medicaid MCO)"
    rows = [["CPT/HCPCS", "Mod", "Description", "Non-Facility", "Facility"],
            ["99202", "", "Office visit, new, straightforward", "$52.10", "$34.80"],
            ["99203", "", "Office visit, new, low", "$80.25", "$58.40"],
            ["99204", "", "Office visit, new, moderate", "$120.60", "$95.15"],
            ["99212", "", "Office visit, est., straightforward", "$41.30", "$27.90"],
            ["99213", "", "Office visit, est., low", "$66.75", "$48.20"],
            ["99214", "", "Office visit, est., moderate", "$94.40", "$71.10"],
            ["99215", "", "Office visit, est., high", "$131.85", "$104.60"],
            ["99381", "", "Preventive visit, new, infant", "$96.00", "$96.00"],
            ["99391", "", "Preventive visit, est., infant", "$88.50", "$88.50"],
            ["99392", "", "Preventive visit, est., age 1-4", "$92.00", "$92.00"],
            ["90460", "", "Immunization admin w/ counseling", "$21.68", "$21.68"],
            ["96110", "", "Developmental screening", "$9.15", "$9.15"],
            ["36415", "", "Routine venipuncture", "$3.00", "$3.00"],
            ["71046", "26", "Chest x-ray, 2 views, professional", "$9.40", "$9.40"],
            ["20610", "", "Arthrocentesis, major joint", "$48.30", "$31.75"]]
    s = [Paragraph("MEDICAID MANAGED CARE NETWORK PROVIDER AGREEMENT", H1),
         Paragraph("Agreement OCHP-MCD-2026-2210", SMALL)]
    s += parties(payer, "400 Example Capitol Plaza, Springfield, IL 62701", "Halvern Pediatrics & Family Care, LLC",
                 "00-0002210", "0000002210", "State Medicaid Managed Care and CHIP", "July 1, 2026", "June 30, 2028")
    s += boilerplate(payer, "Medicaid Managed Care and CHIP")
    s += [PageBreak(), Paragraph("APPENDIX C - FEE SCHEDULE", H1),
          Paragraph("C.1 Covered Services listed below shall be reimbursed at the lesser of billed charges or the fixed "
                    "fee shown. These fees are equal to or greater than the State Medicaid fee-for-service rates in "
                    "effect on the Effective Date.", P),
          table(rows, [0.9 * inch, 0.45 * inch, 2.75 * inch, 1.05 * inch, 1.05 * inch]),
          Spacer(1, 6),
          Paragraph("C.2 <b>Services Not Listed.</b> Covered Services not listed in C.1 shall be reimbursed at "
                    "<b>one hundred percent (100%)</b> of the State Medicaid fee-for-service fee schedule in effect "
                    "on the date of service.", P),
          Paragraph("C.3 <b>Timely Filing.</b> 180 days from date of service.", P),
          Paragraph("C.4 <b>Multiple Procedures.</b> Multiple surgical procedures on the same date of service are "
                    "reimbursed at 100% for the primary procedure and 50% for each additional procedure.", P),
          Spacer(1, 18),
          Paragraph("Executed: /s/ Quinn Notreal, VP Provider Network; /s/ Sam Madeup, DO, Owner.", P)]
    build("OCHP_Medicaid_Halvern_2026.pdf", "OCHP-MCD-2026-2210", s)


def orrindale_redline():
    """Messy document 2: two-column redlined amendment (struck-through prior fees)."""
    path = OUT / "OCHP_Medicaid_Halvern_Amendment1_Redline.pdf"
    doc = BaseDocTemplate(str(path), pagesize=letter, leftMargin=0.6 * inch, rightMargin=0.6 * inch,
                          topMargin=0.6 * inch, bottomMargin=0.8 * inch)
    w = (letter[0] - 1.2 * inch - 0.3 * inch) / 2
    top_h = 1.9 * inch
    top = Frame(0.6 * inch, letter[1] - 0.6 * inch - top_h, letter[0] - 1.2 * inch, top_h, id="top")
    left = Frame(0.6 * inch, 0.8 * inch, w, letter[1] - 1.4 * inch - top_h, id="left")
    right = Frame(0.6 * inch + w + 0.3 * inch, 0.8 * inch, w, letter[1] - 1.4 * inch - top_h, id="right")
    doc.addPageTemplates([PageTemplate(id="two", frames=[top, left, right], onPage=footer("OCHP-MCD-2026-2210-A1 REDLINE"))])
    red = colors.HexColor("#B42318")
    fee = lambda old, new: Paragraph(f'<strike><font color="#B42318">{old}</font></strike>&nbsp;&nbsp;<u>{new}</u>', CELL)
    s = [Paragraph("AMENDMENT NO. 1 (REDLINE) TO MEDICAID MANAGED CARE NETWORK PROVIDER AGREEMENT", H1),
         Paragraph("Amends Agreement OCHP-MCD-2026-2210 between Orrindale Community Health Plan (Medicaid MCO) and "
                   "Halvern Pediatrics &amp; Family Care, LLC. Deleted text is shown struck through in red; new text is "
                   "underlined.", SMALL),
         FrameBreak(),
         Paragraph("1. <b>Effective Date.</b> This Amendment is effective for dates of service on and after "
                   "<b>October 1, 2026</b>.", P),
         Paragraph("2. <b>Fee Schedule.</b> Appendix C, Section C.1 is amended as shown in the table to the right. "
                   "The new fee applies to both non-facility and facility settings. Struck-through amounts are "
                   "deleted and no longer apply.", P),
         Paragraph("3. <b>Smoking Cessation.</b> CPT 99406 is added to Appendix C at the fee shown.", P),
         Paragraph(f'4. <b>Timely Filing.</b> Section C.3 is amended to read: <strike><font color="#B42318">180 days'
                   f'</font></strike> <u>120 days</u> from date of service.', P),
         Paragraph("5. All other terms remain unchanged. This Amendment controls in the event of conflict.", P),
         Spacer(1, 10),
         Paragraph("Executed September 20, 2026. /s/ Quinn Notreal, VP Provider Network; /s/ Sam Madeup, DO.", P),
         FrameBreak(),
         Paragraph("Amended Appendix C entries", H2),
         Table([[Paragraph("<b>CPT</b>", CELL), Paragraph("<b>Description</b>", CELL), Paragraph("<b>Fee (all settings)</b>", CELL)],
                [Paragraph("99213", CELL), Paragraph("Office visit, est., low", CELL), fee("$66.75", "$72.00")],
                [Paragraph("99214", CELL), Paragraph("Office visit, est., moderate", CELL), fee("$94.40", "$101.50")],
                [Paragraph("99406", CELL), Paragraph("Smoking cessation counseling 3-10 min", CELL), Paragraph("<u>$14.25</u>", CELL)]],
               colWidths=[0.6 * inch, 1.6 * inch, 1.2 * inch],
               style=TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#9AA8B5")),
                                 ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EEF3")),
                                 ("VALIGN", (0, 0), (-1, -1), "TOP")]))]
    doc.build(s)
    print("wrote", path.name, "(two-column redline)")


if __name__ == "__main__":
    for old in OUT.glob("*.pdf"):
        old.unlink()
    acme_commercial()
    acme_amendment()
    zephyrine_hmo()
    zephyrine_rate_letter()
    quillon_ma()
    quillon_scanned_letter()
    orrindale_medicaid()
    orrindale_redline()
