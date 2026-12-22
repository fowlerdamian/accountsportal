-- The two documents ISO 9001 names outright (5.2 quality policy, 4.3 scope).
-- They were among the generated documents removed in the procedures rebuild;
-- the audit-readiness meter checks for approved versions of both. Drafts only —
-- the General Manager must read, correct and approve them.

insert into public.compliance_procedures
  (company_domain, code, title, area, summary, owner, iso_clause, sort_order, updated_by, body)
values

('automotivegroup.com.au', 'QMS-01', 'Quality policy', 'Quality',
 'What we commit to on quality, signed by the General Manager.', 'General Manager', '5.2', 132, 'First draft',
$p$## Our policy

Automotive Group Australia designs, engineers and manufactures vehicle-specific components — electrical harnesses, electronics, plastics and fabricated steel and aluminium parts — sold to fleets, fitout partners and dealerships as FleetCraft and to the public as TrailBait.

We want every part to fit the vehicle first time, work as described, and arrive on the day we said it would.

## What we commit to

- **Right first time.** We aim for zero defects reaching a customer. Parts are checked before they become stock and again before they ship.
- **Delivery when promised.** We give dates we can keep, and tell the customer straight away if one is at risk.
- **Meeting requirements.** We meet our customers' requirements and the laws and standards that apply to our products, including the Australian Design Rules and relevant AS/NZS standards.
- **Fixing causes, not symptoms.** When something goes wrong we record it, find the root cause and check the fix worked.
- **Getting better.** We set measurable quality objectives, review them, and act on what they show. Everyone is expected to suggest improvements.
- **Competent people.** Nobody does a job unsupervised until they have been trained and signed off.

## How it is applied

- Quality objectives and their targets are kept under Objectives in the Procedures app and reviewed at each management review.
- This policy is available to everyone in the Procedures app and to customers and other interested parties on request.
- It is reviewed at least once a year at the management review.

## Authorised by

The General Manager. Approval of this document in the Procedures app is the signature.
$p$),

('automotivegroup.com.au', 'QMS-02', 'Scope of the quality management system', 'Quality',
 'What the quality system covers and what it does not.', 'General Manager', '4.3', 134, 'First draft',
$p$## Organisation

Automotive Group Australia Pty Ltd (ABN 34 656 363 638), trading as Automotive Group Australia, FleetCraft and TrailBait.

## Site

8 Ribbon Gum Ave, Armidale NSW 2350, Australia. All activities in scope are managed from this site.

## What is covered

The design, development, manufacture, assembly, warehousing, sale and after-sales support of vehicle-specific automotive components and accessories:

- electrical harnesses and electronics
- plastic components
- fabricated steel and aluminium components
- pre-engineered fitout kits made up of the above

It covers products sold to fleet operators, fitout partners, dealerships and distributors, and to the public through the online store.

## Outsourced processes

Some manufacturing steps, customer service and marketing are carried out by external providers. They remain within the scope of this system and are controlled through purchasing and supplier approval (PUR-01, PUR-02, PUR-03).

## Exclusions

No requirement of ISO 9001:2015 is excluded.

If monitoring and measuring equipment that needs calibration is not used, clause 7.1.5.2 (measurement traceability) does not apply; record the reason here before approving.

## Interested parties

Customers (fleet, trade and retail), employees and contractors, suppliers, and the regulators responsible for vehicle and electrical safety standards.

## Review

This scope is reviewed at the management review, and whenever products, sites or outsourced processes change.
$p$)

on conflict (company_domain, code) do nothing;
