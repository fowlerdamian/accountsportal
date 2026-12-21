-- First set of working procedures for the Procedures library.
--
-- Written from the team's own answers in the old ISO interview and from how
-- the portal, Cin7, Shopify and ShipStation are actually used. Every row lands
-- as an unapproved draft (the insert trigger forces draft / v0): each one must
-- be read and corrected by its owner before it is approved.

insert into public.compliance_procedures
  (company_domain, code, title, area, summary, owner, iso_clause, sort_order, updated_by, body)
values

('automotivegroup.com.au', 'SAL-01', 'Quoting and accepting a trade or fleet order', 'Sales & Orders',
 'From a request for quote to a confirmed sale order in Cin7.', 'General Manager', '8.2', 10, 'First draft',
$p$## Purpose

Make sure we only accept orders we can deliver: the right part for the vehicle, at an agreed price, by an agreed date.

## When to use it

A distributor, dealership, fleet operator or fitout partner asks for a price or sends a purchase order. Online store orders follow SAL-02.

## Who

Sales (General Manager) owns the quote. Procurement confirms stock and lead time. Engineering confirms fitment for anything not already in the range.

## Steps

1. Record the request against the customer: vehicle make, model, year and variant, the parts wanted, quantity, and the date they need it.
2. Check each part suits that vehicle. If it is not a standard catalogue fitment, ask Engineering before quoting.
3. Check stock in Cin7. If we do not hold enough, get a lead time from Procurement before promising a date.
4. Send the quote with part numbers, price ex GST, freight, lead time and how long the quote is valid.
5. When the customer's purchase order arrives, compare it line by line with the quote. Query any difference before accepting.
6. Enter the sale order in Cin7 with the customer's PO number as the reference, and confirm the dispatch date to the customer in writing.
7. If the date later slips, tell the customer the same day you find out and give the new date.

## If something goes wrong

- The PO does not match the quote: do not enter the order until the customer confirms which is correct.
- We cannot meet the date: say so before accepting. A late promise counts against the on-time target.

## Records

Quote, customer PO and order confirmation, kept against the sale order in Cin7.

## Target

98% of orders delivered on or before the confirmed date.
$p$),

('automotivegroup.com.au', 'SAL-02', 'Processing online store orders', 'Sales & Orders',
 'TrailBait web orders from payment through to the warehouse.', 'Operations', '8.2', 20, 'First draft',
$p$## Purpose

Get every paid online order to the warehouse correctly and on the day it should ship.

## When to use it

Every business day, for orders placed through the TrailBait online store.

## Who

Operations checks the order queue. The Stock Picker picks and packs (WHS-01). Customer Service answers the customer.

## Steps

1. Open the day's orders in Cin7. Orders paid on the online store arrive there automatically.
2. Check each new order for anything that stops it shipping: missing or incomplete address, a note from the customer, a part that does not suit the vehicle they selected, or an out-of-stock line.
3. If something needs the customer, contact them the same day and note it on the order.
4. Release orders that are ready for picking. Orders placed before midday ship the same day; later orders ship the next business day.
5. For an out-of-stock line, tell the customer the expected date and offer to split the shipment or refund that line.
6. At the end of the day, check nothing released before midday is still unshipped. Anything that is goes to Operations before you leave.

## If something goes wrong

- An order is in the store but not in Cin7: tell Systems, and do not key it by hand until they confirm it will not duplicate.
- The customer chose the wrong part for their vehicle: confirm the correct part with them before shipping. Sending the wrong part costs more than a day's delay.

## Records

The sale order in Cin7, including any notes and customer contact.
$p$),

('automotivegroup.com.au', 'WHS-01', 'Picking, packing and dispatch', 'Warehouse & Dispatch',
 'Daily pick, pack, label and courier hand-over.', 'Operations', '8.5', 30, 'First draft',
$p$## Purpose

Send the right parts, complete and undamaged, on the day we said we would.

## When to use it

Every order released for picking.

## Who

Stock Picker. Operations covers and resolves problems.

## What you need

Cin7, ShipStation, the label station printer, packing materials.

## Steps

1. Take the next order to pick in Cin7. Work oldest first, and anything placed before midday must leave today.
2. Pick each line from its location. Check the part number on the item against the order, not just the bin.
3. Check quantity and condition. Look for damaged packaging, missing hardware bags and missing harness plugs.
4. Authorise the pick in Cin7. The install-guide label and any product barcode labels print at the label station on their own.
5. Put the guide label on the pack. If a label you expected does not print, see below.
6. Pack so nothing can move or rub in transit. Heavy items at the bottom, loose hardware bagged and taped to the main part.
7. Create the shipping label in ShipStation, check the address and weight, and fix the label to the largest flat face.
8. Place packed orders in the courier collection area. Tracking goes to the customer when the label is created.
9. Before the courier arrives, count the parcels against the day's shipments.

## If something goes wrong

- Stock is short or the bin is empty: stop, tell Operations, and do not substitute a different part.
- The part looks damaged or wrong: do not ship it. Follow QUA-01.
- A guide label does not print: check the label station page is open and the printer has labels, then tell Systems. Do not send the order without its guide label.

## Records

Pick, pack and ship status on the sale order in Cin7; the shipment and tracking number in ShipStation.

## Target

Orders placed before midday ship the same day. 98% on time.
$p$),

('automotivegroup.com.au', 'WHS-02', 'Receiving goods and incoming inspection', 'Warehouse & Dispatch',
 'Check deliveries against the purchase order before they become stock.', 'Procurement Manager', '8.4 / 8.6', 40, 'First draft',
$p$## Purpose

Stop wrong, short or faulty goods from reaching the shelves and then a customer.

## When to use it

Every delivery from a supplier, including samples and returns from sub-contractors.

## Who

The Stock Picker receives and counts. The Procurement Manager inspects and decides.

## Steps

1. Before signing for the delivery, check the number of cartons and look for visible damage. Write any damage on the driver's paperwork and photograph it.
2. Find the purchase order in Cin7 from the packing slip. If there is no PO, hold the goods aside and tell Procurement.
3. Count each line against the PO and the packing slip. Record what actually arrived, not what the slip says.
4. Inspect a sample from each line: correct part and revision, no damage, finish acceptable, all hardware present. For harnesses and electronics, check connectors and plugs against the previous good batch.
5. For a first delivery of a new part or from a new supplier, check every unit, and have Engineering confirm fitment before it is released.
6. If everything is right, receive the PO in Cin7 and put the stock away in its location.
7. If anything is wrong, do not receive those units. Tag them, put them on the nonconforming shelf and follow QUA-01.
8. Tell Procurement about any shortage, over-supply or rejection the same day so the supplier can be contacted.

## If something goes wrong

- The supplier's invoice does not match what was received: Accounts pays for what was received only, once Procurement confirms.
- Urgent stock fails inspection: only the Quality Manager can release it, and the decision is recorded in the Quality log.

## Records

The received PO in Cin7. A nonconformance record in the [Quality log](/compliance/log) for every rejection.

## Target

Fewer than 2% of incoming lines rejected.
$p$),

('automotivegroup.com.au', 'WHS-03', 'Replacement and reship picks', 'Warehouse & Dispatch',
 'Sending a replacement part raised from a support case.', 'Operations', '8.5 / 8.7', 50, 'First draft',
$p$## Purpose

Get a replacement to the customer quickly, and keep the support case and the stock records accurate.

## When to use it

Customer Service has raised a replacement or reship from a case in the Support Hub.

## Who

Customer Service raises the pick request. The Stock Picker picks and ships it. The case owner follows up.

## Steps

1. Customer Service: on the case, raise the replacement pick with the exact part, quantity and delivery address. Say why it is being replaced.
2. Stock Picker: open the Warehouse board in the Support Hub and take the request. Requests there are done before normal picks the same day.
3. Pick and check the part as in WHS-01. If the original was faulty, check the replacement comes from a different batch where possible.
4. Ship through ShipStation and mark the request dispatched on the Warehouse board. The tracking number is recorded on the case.
5. If the case needs the old part back, create the return label in ShipStation and send it to the customer (CS-02).
6. Case owner: the portal creates a follow-up task once the reship has a tracking number. Confirm delivery with the customer, then close the case.

## If something goes wrong

- The replacement part is out of stock: tell the case owner straight away so the customer is told, and offer a refund if the wait is not acceptable.
- A second replacement is needed for the same fault: stop and raise a nonconformance (QUA-01). Do not keep sending parts from the same batch.

## Records

The case and its action items in the Support Hub; the shipment in ShipStation.
$p$),

('automotivegroup.com.au', 'CS-01', 'Handling a customer complaint or support case', 'Customer Service',
 'Log it, acknowledge within 24 hours, resolve it, and learn from it.', 'Operations', '8.2.1 / 9.1.2', 60, 'First draft',
$p$## Purpose

Fix the customer's problem quickly and capture what went wrong so it does not happen again.

## When to use it

Any complaint, fitment problem, missing part, damage in transit, warranty query or product fault, however it reaches us: phone, email, website form, online store or a distributor.

## Who

Customer Service owns the case. Operations decides anything outside the standard remedies. Engineering advises on fitment and faults.

## Steps

1. Create a case in the Support Hub with the order number, the customer's vehicle, what they report and any photos.
2. Acknowledge the customer within 24 hours, even if you do not have an answer yet. Tell them what happens next and when.
3. Establish the facts: was it the right part for the vehicle, was anything missing from the pack, was it damaged on arrival, or is the part faulty?
4. Choose the remedy. Under the Fitment Guarantee the customer gets a replacement or a refund. Missing parts are sent straight away (WHS-03).
5. Add an action item on the case for anything someone else must do, assigned to that person with a due date.
6. Keep the customer updated until it is resolved. Do not leave a case more than two business days without contact.
7. If the cause was our product, packing or process, raise a nonconformance in the [Quality log](/compliance/log) and note its reference on the case.
8. Close the case only when the customer has confirmed it is resolved or has not replied to two follow-ups. Complete or cancel every action item before closing.

## If something goes wrong

- A safety concern, or the same fault for the third time: tell the Quality Manager and Operations the same day.
- The customer asks for something outside the standard remedies: Operations decides.

## Records

The case, its updates and action items in the Support Hub.

## Target

Every complaint acknowledged within 24 hours. No major complaints in a quarter.
$p$),

('automotivegroup.com.au', 'CS-02', 'Returns and warranty claims', 'Customer Service',
 'Getting a part back, inspecting it and deciding the outcome.', 'Operations', '8.7', 70, 'First draft',
$p$## Purpose

Bring returned parts back under control, give the customer a fair outcome, and find out why the part failed.

## When to use it

A customer is sending a part back: change of mind, wrong part, damage or a warranty claim.

## Who

Customer Service manages the case. The Stock Picker receives the return. The Procurement Manager inspects it. Engineering assesses faults.

## Steps

1. Open or update the case in the Support Hub (CS-01). Record the reason for return and the purchase date.
2. If we are paying for the return, mark the case as needing a return label. The warehouse creates it in ShipStation and it is emailed to the customer.
3. When the part arrives, the Stock Picker matches it to the case and puts it on the nonconforming shelf. Returned parts never go straight back into stock.
4. Inspect the part: is it complete, has it been fitted, is it damaged, does it show the fault described?
5. Decide the outcome and record it on the case: restock, rework, return to supplier, or scrap.
6. For a faulty part, raise a nonconformance in the [Quality log](/compliance/log) with the batch or PO if known. Engineering records the cause.
7. Issue the refund or replacement and tell the customer. Accounts processes refunds on the Operations Manager's instruction.
8. Adjust stock in Cin7 to match the outcome, then close the case.

## If something goes wrong

- The part comes back damaged by fitting or misuse: photograph it and refer to Operations before refusing the claim.
- Several returns of the same part: the Quality Manager opens a corrective action (QUA-02).

## Records

The case in the Support Hub, the credit note or refund in Cin7, and the Quality log record for faults.
$p$),

('automotivegroup.com.au', 'CS-03', 'Customer feedback and satisfaction', 'Customer Service',
 'How we collect feedback and what we do with it.', 'General Manager', '9.1.2', 80, 'First draft',
$p$## Purpose

Know what customers think of us, and act on it.

## When to use it

Continuously for reviews and complaints; quarterly for the satisfaction review; yearly for key account reviews.

## Who

The General Manager owns the review. Customer Service and Marketing collect the feedback.

## Steps

1. Collect feedback from every channel: support cases, product reviews on the online store, survey replies, and comments from distributors and fleet customers.
2. Reply to every negative review or comment within two business days. If there is a real problem behind it, open a case (CS-01).
3. Each month, Operations reviews the complaints and returns for the month: how many, about which products, and what caused them.
4. Each quarter, send the satisfaction survey and record the average score and the number of replies.
5. Once a year, hold a review with each key fleet and dealership customer covering delivery, quality and what they need next.
6. Share the results at the monthly team meeting, good and bad.
7. Raise an improvement in the [Quality log](/compliance/log) for anything that keeps coming up.

## Records

Survey results and account review notes. Monthly complaint figures. These are inputs to the management review (QUA-04).

## Target

Average satisfaction score of 8 out of 10 or better.
$p$),

('automotivegroup.com.au', 'PUR-01', 'Raising a purchase order', 'Purchasing & Suppliers',
 'Ordering stock and materials from approved suppliers.', 'Procurement Manager', '8.4', 90, 'First draft',
$p$## Purpose

Buy the right thing, from an approved supplier, with the requirement written down clearly enough that the supplier cannot get it wrong.

## When to use it

Any purchase of stock, components, materials or sub-contract work.

## Who

The Procurement Manager raises purchase orders. The General Manager approves spending above the agreed limit.

## Steps

1. Confirm the need: check stock on hand, stock on order and open sale orders in Cin7 before ordering.
2. Use a supplier on the approved supplier list. For a new supplier, complete PUR-02 first.
3. Raise the purchase order in Cin7 with the part number, description, quantity, price and required date.
4. Attach or reference the current drawing or specification revision for anything made to our design. Never rely on the supplier's old copy.
5. State any inspection, test, packaging or labelling requirement on the PO.
6. Get approval where the value needs it, then send the PO and ask the supplier to confirm price and delivery date in writing.
7. Record the confirmed date on the PO and chase before it falls due, not after.
8. On delivery, the goods are checked under WHS-02.

## If something goes wrong

- The supplier cannot meet the date: tell Sales and Operations the same day so customers can be told.
- The price or specification changes after the order: amend the PO and get the change confirmed in writing.

## Records

The purchase order and supplier confirmation in Cin7.
$p$),

('automotivegroup.com.au', 'PUR-02', 'Approving a new supplier', 'Purchasing & Suppliers',
 'Evaluating a supplier before the first production order.', 'Procurement Manager', '8.4.1', 100, 'First draft',
$p$## Purpose

Only buy production parts from suppliers who have shown they can meet our quality, price and delivery needs.

## When to use it

Before the first production order with any new supplier, and when an existing supplier starts making a different type of part for us.

## Who

The Procurement Manager runs the evaluation. Engineering checks samples. The General Manager approves the addition.

## Steps

1. Record the supplier's details, what they will supply, and why they are needed (new part, second source, better price or lead time).
2. Ask for samples and technical documentation: drawings or datasheets, material and compliance certificates relevant to the part.
3. Engineering checks the samples for dimensions, fit on the vehicle and function. Record the result.
4. Compare price, minimum order quantity, lead time and payment terms with our existing suppliers.
5. Confirm they can meet the volumes and delivery dates we expect.
6. If the samples pass and terms are acceptable, the General Manager approves and the supplier is added to the approved supplier list.
7. Treat the first production delivery as a trial: every unit is inspected (WHS-02) before the supplier is treated as established.

## If something goes wrong

- Samples fail: give the supplier written feedback and one chance to resubmit. A second failure ends the evaluation.
- We need the part urgently from an unapproved supplier: the General Manager can approve a single order, and every unit is inspected on arrival.

## Records

Evaluation notes and sample results, kept with the supplier's entry on the approved supplier list.
$p$),

('automotivegroup.com.au', 'PUR-03', 'Supplier performance review', 'Purchasing & Suppliers',
 'Quarterly scorecards, annual audits and what happens when a supplier slips.', 'Procurement Manager', '8.4.1', 110, 'First draft',
$p$## Purpose

Keep the approved supplier list honest: suppliers stay on it by performing.

## When to use it

Every quarter for all active suppliers. Once a year for the five most critical.

## Who

Procurement Manager.

## Steps

1. Each quarter, score every active supplier on two things: deliveries on time against the confirmed date, and lines rejected at incoming inspection.
2. Add any nonconformances raised against them in the [Quality log](/compliance/log) during the quarter.
3. Record the scorecard and compare it with the previous quarter.
4. For a supplier that has slipped on quality or delivery, send written notice and ask for a corrective action plan within 30 days.
5. Check the plan was carried out and that the next deliveries show the improvement.
6. If performance does not recover, remove the supplier from the approved list and move the work to another supplier (PUR-02 for a new one).
7. Once a year, audit the five most critical suppliers: quality control, delivery capability and compliance with our specifications. Record the findings.
8. Report the scorecards to the management review (QUA-04).

## Records

Quarterly scorecards, corrective action plans and audit notes, kept with the approved supplier list.

## Target

Fewer than 2% of incoming lines rejected across all suppliers.
$p$),

('automotivegroup.com.au', 'ENG-01', 'Developing a new product', 'Product & Engineering',
 'From idea to a product ready to sell, through the Projects stages.', 'Operations', '8.3', 120, 'First draft',
$p$## Purpose

Bring a new product to market that fits the vehicle first time, can be made repeatably and is supported with an install guide.

## When to use it

Any new product, or a change to an existing product that affects fit, form or function.

## Who

Engineering (Electronics, Mechanical, Design) does the work. The General Manager decides what goes ahead. Procurement sources parts.

## Steps

1. **Idea.** Record it in the Projects app with the vehicle, the customer need and the expected demand. Ideas ranked above 6 out of 10 become projects.
2. **Sketch.** Agree what the product must do: vehicle variants covered, mounting points, electrical loads, standards that apply (ADR, AS/NZS).
3. **CAD.** Design it. A second engineer reviews the design before any prototype money is spent.
4. **Prototype.** Build or order the prototype. Record what differs from the design.
5. **Testing.** Fit it to the actual vehicle. Check fit without modification, function, electrical load and clearances. Photograph the installation.
6. Fix what testing found and repeat the test. Do not move on with known fitment issues.
7. Release for production: final drawings at a stated revision, bill of materials and product in Cin7, supplier approved (PUR-02), packaging designed.
8. Write and publish the install guide in the Guide app and link it to the product so its label prints at dispatch.
9. **Complete.** Inspect the first production batch in full (ENG-02) before it goes on sale.

## If something goes wrong

- A design change after release: treat it as a new revision. Update the drawing, the bill of materials and the install guide together, and tell Procurement so old stock is not mixed with new.

## Records

The project and its files in the Projects app; drawings and test photos; the published install guide.
$p$),

('automotivegroup.com.au', 'ENG-02', 'Production checks and final inspection', 'Product & Engineering',
 'First-off, in-process and final checks before parts become saleable stock.', 'Operations', '8.5 / 8.6', 130, 'First draft',
$p$## Purpose

Find a fault at the bench, not on a customer's vehicle.

## When to use it

Every production batch made or assembled in-house, and the first batch of any new or changed product.

## Who

The person building the batch does the checks. The relevant engineer signs off the first-off. The Quality Manager decides on anything that fails.

## Steps

1. Before starting, confirm you have the current drawing or build instruction revision.
2. Build the first unit and check it fully against the drawing: dimensions, hole positions, connectors, wire colours and lengths, finish.
3. Have the engineer sign off the first-off before building the rest. For a new product, trial-fit it on the vehicle.
4. During the run, check as you go. Harnesses and electronics: test every unit for continuity and correct function. Fabricated parts: check the first, the last and regularly in between.
5. Final check on every unit: complete, correct hardware bag, no damage, labelled with the right part number.
6. Anything that fails is tagged and put on the nonconforming shelf straight away (QUA-01). Do not rework it and return it to the batch without it being recorded.
7. If more than one unit fails for the same reason, stop the run and tell the engineer.
8. Record the batch: quantity built, quantity passed, quantity failed and why.
9. Book the passed quantity into stock in Cin7.

## Records

Batch record with first-off sign-off and pass and fail quantities. Failures in the [Quality log](/compliance/log).

## Target

96% or more of units pass first time. Scrap and rework under 5% of output.
$p$),

('automotivegroup.com.au', 'QUA-01', 'Nonconforming product', 'Quality',
 'What to do with any part that is wrong, damaged or suspect.', 'Quality Manager', '8.7', 140, 'First draft',
$p$## Purpose

Make sure a part that is not right cannot be used or shipped by mistake, and that someone with authority decides what happens to it.

## When to use it

Any time a part is found wrong, damaged, incomplete or suspect: at receiving, during production, at picking, or returned by a customer.

## Who

Anyone can and must stop a suspect part. The Quality Manager decides what happens to it.

## Steps

1. Stop. Do not use, pack or ship the part.
2. Tag it with the part number, what is wrong, the date and your name.
3. Move it to the nonconforming shelf, away from good stock.
4. Check whether others are affected: the rest of the batch, the same delivery, stock already on the shelf. Tag and move those too.
5. Raise a nonconformance in the [Quality log](/compliance/log): part, quantity, where it was found, the PO or batch, and a photo if it helps.
6. The Quality Manager decides the disposition and records it: scrap, rework, return to supplier, or use as is with the reason.
7. If any may already have been shipped, the Quality Manager and Operations contact the affected customers.
8. Carry out the decision. Reworked parts are inspected again before going back into stock.
9. Adjust stock in Cin7 and close the record once the parts are dealt with.

## If something goes wrong

- The same fault appears again, or the fault is serious: the Quality Manager opens a corrective action (QUA-02).
- Pressure to ship a suspect part to meet a date: the answer is no until the Quality Manager has recorded a decision.

## Records

The nonconformance record in the Quality log, kept for at least 2.5 years.
$p$),

('automotivegroup.com.au', 'QUA-02', 'Corrective action', 'Quality',
 'Finding the root cause of a problem and proving the fix worked.', 'Quality Manager', '10.2', 150, 'First draft',
$p$## Purpose

Stop a problem from coming back, rather than fixing it each time it appears.

## When to use it

A nonconformance that is serious or has repeated; a justified customer complaint; an audit finding; a missed target; a supplier failure.

## Who

The Quality Manager opens and closes corrective actions. The head of the area where the problem arose investigates it.

## Steps

1. Raise a corrective action in the [Quality log](/compliance/log), linked to the nonconformance, case or audit finding that prompted it. Assign an owner and a due date.
2. Contain it first: make sure no more affected product can reach a customer.
3. Find the root cause. Ask why five times; for a problem with several possible causes, map them out (people, method, material, equipment, design). Record the cause, not the symptom.
4. Decide the action that removes the cause. Check whether the same cause could exist in other products or processes.
5. Carry it out. If a procedure, drawing or guide has to change, change it and get it approved.
6. Verify it worked: inspect the next batch against the original fault, or watch the measure that was failing, for at least 10 working days.
7. The Quality Manager closes the record with the evidence. If it did not work, it stays open and goes back to step 3.

## Time limits

- Critical (affects fitment, safety or a delivery commitment): cause found and action in place within 10 working days.
- Everything else: within 20 working days.

## Records

The corrective action record in the Quality log, with root cause, action and verification. Open and overdue actions are reported to the management review (QUA-04).
$p$),

('automotivegroup.com.au', 'QUA-03', 'Internal audit', 'Quality',
 'Checking once a year that each area works the way its procedures say.', 'Quality Manager', '9.2', 160, 'First draft',
$p$## Purpose

Find out whether we do what our procedures say, and whether the procedures are any good, before a customer or an external auditor finds out for us.

## When to use it

Every area at least once a year. Areas with past findings or higher risk more often.

## Who

Two trained internal auditors. Neither audits their own area.

## Steps

1. At the start of each year, the Quality Manager sets the audit programme: which area, which month, which auditor.
2. Before the audit, the auditor reads the procedures for the area and the last audit's findings.
3. Tell the area a week ahead. An audit is not a surprise inspection.
4. Audit by watching the work and looking at records. Pick real examples: an order, a purchase order, a case, a batch. Follow each one through the procedure.
5. For each thing checked, note what you saw and whether it matched the procedure.
6. Tell the area what you found before you leave, so nothing in the report is a surprise.
7. Write the report within 5 working days: scope, what was checked, findings and observations.
8. Enter each finding in the [Quality log](/compliance/log) as an audit finding with an owner and a due date. Serious findings also get a corrective action (QUA-02).
9. Check the fixes at the due date, and audit that area again sooner if the findings were serious.

## Records

The audit programme, each audit report, and the findings in the Quality log. Results go to the management review (QUA-04).

## Target

Audit score of 90% or better in each area.
$p$),

('automotivegroup.com.au', 'QUA-04', 'Management review', 'Quality',
 'Twice-yearly review of how the business and its quality system are performing.', 'General Manager', '9.3', 170, 'First draft',
$p$## Purpose

Have the people who run the business look at the evidence together and decide what to change.

## When to use it

Twice a year.

## Who

The General Manager chairs. Operations, the Quality Manager, the Procurement Manager and department heads attend.

## Steps

1. Two weeks before, the Quality Manager gathers the figures for the period: on-time delivery, scrap and rework, first-pass yield, complaints and returns, satisfaction score, supplier scorecards.
2. Add the open and overdue items from the [Quality log](/compliance/log), the internal audit results, and any changes in the business that affect quality (new products, suppliers, staff, systems).
3. Start the meeting with the actions from the last review: done, or why not.
4. Go through each measure against its target. Where a target was missed, agree why and what will be done.
5. Review the risks: supply, key people, capacity, systems. Add or re-rate them in the Quality log.
6. Decide what changes: targets, resources, procedures, training, improvements.
7. Record every decision as an action with one owner and a date.
8. Issue the minutes within 5 business days and track the actions monthly until they are closed.

## Records

Management review minutes and the action list, kept for at least 2.5 years.
$p$),

('automotivegroup.com.au', 'QUA-05', 'Controlling procedures and documents', 'Quality',
 'How procedures are written, approved, changed and withdrawn.', 'Quality Manager', '7.5', 180, 'First draft',
$p$## Purpose

Make sure everyone works from the current, approved version of a procedure, and that we can show what the procedure said at any point in the past.

## When to use it

Whenever a procedure is written, changed, reviewed or no longer needed.

## Who

Anyone can draft or edit a procedure. The General Manager or Operations approves. The Quality Manager keeps the library in order.

## Steps

1. Write or edit the procedure in the Procedures app. It saves as a draft. A draft is not an instruction to work to.
2. For a change to an approved procedure, say what changed. The note goes in the version history.
3. Ask the people who do the job to read the draft. If they would not do it that way, fix the procedure or agree to fix the practice.
4. The General Manager or Operations approves it. The app records who approved, when, and gives it the next version number.
5. Everyone it applies to opens the procedure and confirms they have read it. The procedure page shows who has and who has not.
6. The app sets a review date one year ahead. At review, read it against how the work is actually done, then change it or approve it again.
7. To withdraw a procedure, do not delete it. Change the title to start with "Withdrawn", say why in the change note, and approve it.

## Rules

- The Procedures app is the only controlled copy. A printed or downloaded copy is uncontrolled the moment it is printed.
- Earlier versions stay in the version history and are never edited.
- Documents from outside (customer drawings, standards) are kept with the job or project they belong to, with their revision noted.
- Quality records are kept for at least 2.5 years.

## Records

The version history and read confirmations in the Procedures app.
$p$),

('automotivegroup.com.au', 'QUA-06', 'Suggesting and making improvements', 'Quality',
 'How anyone raises an idea and what happens to it.', 'Operations', '10.3', 190, 'First draft',
$p$## Purpose

Make it easy for the people doing the work to improve it.

## When to use it

Whenever you see a better, faster, safer or cheaper way of doing something, or something that keeps going wrong.

## Who

Everyone raises ideas. Operations reviews them. The General Manager decides on anything that costs money.

## Steps

1. Record the idea in the [Quality log](/compliance/log) as an improvement: what the problem is and what you suggest. Rough is fine.
2. Operations reviews new ideas at the monthly team meeting and gives each one an answer: do it, look into it, or not now, with the reason.
3. Ideas to go ahead get an owner and a date.
4. Before changing anything, note how things are now: time taken, rework, complaints, cost. Otherwise you cannot tell whether it worked.
5. Make the change. If it changes how a job is done, update the procedure (QUA-05).
6. After a month, compare with the starting point and record the result.
7. Close the record and tell the person who suggested it what happened.

## Records

Improvement records in the Quality log. Completed improvements are reported to the management review (QUA-04).
$p$),

('automotivegroup.com.au', 'HR-01', 'Inducting and training a new team member', 'People',
 'First weeks, training on procedures and keeping the training record.', 'Operations', '7.2 / 7.3', 200, 'First draft',
$p$## Purpose

Make sure nobody does a job on their own until they have been shown how and someone has checked they can do it.

## When to use it

A new starter, a contractor or agency worker, or an existing team member taking on a new task.

## Who

The person's manager. Operations keeps the training record.

## Steps

1. Before day one: set up their portal login and the systems their role needs, and choose who will train them.
2. Day one: walk them through the site, safety rules and who does what.
3. Give them the list of procedures for their role. They read each one in the Procedures app and confirm they have read it.
4. Show them each task, then watch them do it, then let them do it with someone nearby. Use the procedure as the checklist.
5. When they can do a task correctly without help, the manager signs it off in the training record with the date.
6. Do not give them unsupervised work on a task that has not been signed off.
7. Review after one month: what is signed off, what is outstanding, what else they need.
8. When a procedure changes, everyone it affects reads the new version and confirms it. For a significant change, the manager shows them the new way.

## Records

Read confirmations in the Procedures app. The training record showing each person, each task, who signed it off and when. Certificates for any licence or qualification the role requires.
$p$)

on conflict (company_domain, code) do nothing;
