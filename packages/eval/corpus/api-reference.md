# Kaveri Partner API v2 Reference

## Overview

The Kaveri Partner API lets trade customers read the catalogue, check stock, place and track orders, download invoices and raise returns from their own systems. All requests go to https://api.kaveritools.example and every response is JSON unless an endpoint says otherwise.

## Authentication

Every request carries an API key in the Authorization header, in the form Authorization: Bearer followed by the key. Keys are created in the trade portal under Settings, API keys. Each key has a list of scopes, such as orders:read, and a request fails with 403 SCOPE_MISSING when the key lacks the scope an endpoint needs.

Keys do not expire, but an account administrator can revoke one at any time. A revoked or mistyped key fails with 401 INVALID_KEY. Never put a key in a URL or in code that runs in a browser.

## Rate limits

Each endpoint has its own limit, counted per key over a rolling minute. Every response carries the headers X-RateLimit-Limit and X-RateLimit-Remaining. A request over the limit fails with 429 RATE_LIMITED and a Retry-After header that gives the number of seconds to wait.

Accounts on the Enterprise plan can ask their account manager for limits up to three times higher.

## Pagination

List endpoints return at most 50 items per page. The response has a next_cursor field; pass it as the cursor query parameter to get the next page. When next_cursor is null there are no more pages. Cursors stay valid for 24 hours.

## Errors

An error response has the HTTP status and a body of the form {"error": {"code": "...", "message": "..."}}. The code is stable and safe to compare in code; the message is for people and can change. Every response also has an X-Request-Id header; quote it when contacting support.

## Webhook signatures

Each webhook delivery is a POST with a JSON body and an X-Kaveri-Signature header. The header holds a timestamp and an HMAC-SHA256 of the timestamp and the raw body, computed with the webhook's signing secret. To check that a delivery is genuine, compute the same HMAC and compare it with a constant-time comparison, and reject deliveries whose timestamp is more than five minutes old.

A delivery that does not get a 2xx answer within 10 seconds is retried up to 8 times over 24 hours, with the wait doubling each time.

## Versioning and deprecation

The version is part of the path. Additive changes, such as new fields or new endpoints, can arrive in any minor version without notice. Breaking changes only come in a new major version.

Version 1 of the API will be switched off on 31 March 2027. Until then, version 1 responses carry a Deprecation header. Customers still on version 1 should move to version 2 before that date.

## Sandbox

A sandbox at https://sandbox.kaveritools.example accepts the same requests with sandbox keys. Orders placed there are never dispatched, and the sandbox is reset every Sunday at 02:00 IST.

## GET /v2/products

Lists products in the catalogue, newest first.

Required scope: catalogue:read. Rate limit: 300 requests per minute per key. Available since version 2.0.

Parameters:

- category (query, string, optional): a category prefix such as HNG or VLV.
- status (query, string, optional): active or discontinued; the default is active.
- cursor (query, string, optional): the next_cursor value from the previous page.

Errors:

- 400 INVALID_CATEGORY: the category prefix is not one of the twelve known prefixes.

## GET /v2/products/{code}

Returns one product with its price, GST rate and replacement code if it is discontinued.

Required scope: catalogue:read. Rate limit: 300 requests per minute per key. Available since version 2.0.

Parameters:

- code (path, string, required): the full product code, for example VLV-112.

Errors:

- 404 PRODUCT_NOT_FOUND: no product has this code.

## GET /v2/stock/{code}

Returns live stock for one product in each warehouse.

Required scope: stock:read. Rate limit: 120 requests per minute per key. Available since version 2.1.

Parameters:

- code (path, string, required): the full product code.
- warehouse (query, string, optional): limit the result to one warehouse: Hosur, Coimbatore, Pune or Bhiwandi.

Errors:

- 404 PRODUCT_NOT_FOUND: no product has this code.
- 400 UNKNOWN_WAREHOUSE: the warehouse name is not recognised.

Stock figures are cached for 60 seconds, so two calls a few seconds apart can return the same numbers.

## POST /v2/stock/reservations

Holds stock for a customer before an order is placed.

Required scope: stock:write. Rate limit: 60 requests per minute per key. Available since version 2.3.

Parameters:

- code (body, string, required): the full product code.
- quantity (body, integer, required): units to hold, from 1 to 5000.
- holdMinutes (body, integer, optional): how long to hold the stock, from 5 to 120 minutes; the default is 30.

Errors:

- 409 INSUFFICIENT_STOCK: fewer units are free than the quantity asked for.
- 422 PRODUCT_DISCONTINUED: discontinued products cannot be reserved.

A reservation that is not turned into an order before it expires is released automatically.

## POST /v2/orders

Places an order. Reserved stock is used first, then free stock.

Required scope: orders:write. Rate limit: 30 requests per minute per key. Available since version 2.0.

Parameters:

- lines (body, array, required): up to 200 lines, each with a code and a quantity.
- reservationIds (body, array, optional): reservations to use for this order.
- poNumber (body, string, optional): the customer's own purchase order number, up to 40 characters.

Errors:

- 409 INSUFFICIENT_STOCK: a line asks for more units than are free.
- 422 CREDIT_LIMIT_EXCEEDED: the order would take the account over its credit limit.
- 400 TOO_MANY_LINES: the order has more than 200 lines.

Send an Idempotency-Key header so that a retried request cannot create the same order twice.

## GET /v2/orders/{orderId}

Returns one order with its lines and current status.

Required scope: orders:read. Rate limit: 120 requests per minute per key. Available since version 2.0.

Parameters:

- orderId (path, string, required): the order number, for example ORD-2026-00412.

Errors:

- 404 ORDER_NOT_FOUND: no order has this number.

## PATCH /v2/orders/{orderId}

Changes the quantities or purchase order number of an order that has not been picked yet.

Required scope: orders:write. Rate limit: 30 requests per minute per key. Available since version 2.2.

Parameters:

- orderId (path, string, required): the order number.
- lines (body, array, optional): the new quantities; a quantity of 0 removes the line.
- poNumber (body, string, optional): a new purchase order number.

Errors:

- 409 ORDER_ALREADY_PICKED: the warehouse has started picking the order, so it can no longer change.
- 404 ORDER_NOT_FOUND: no order has this number.

## DELETE /v2/orders/{orderId}

Cancels an order that has not been dispatched.

Required scope: orders:write. Rate limit: 30 requests per minute per key. Available since version 2.0.

Parameters:

- orderId (path, string, required): the order number.

Errors:

- 409 ORDER_ALREADY_DISPATCHED: the order has left the warehouse; raise a return instead.

A cancelled order keeps its number and shows the status cancelled.

## GET /v2/invoices

Lists invoices for the account, newest first.

Required scope: invoices:read. Rate limit: 60 requests per minute per key. Available since version 2.0.

Parameters:

- from (query, date, optional): the earliest invoice date, as YYYY-MM-DD.
- to (query, date, optional): the latest invoice date, as YYYY-MM-DD.
- unpaid (query, boolean, optional): true to list only unpaid invoices.

Errors:

- 400 INVALID_DATE_RANGE: from is later than to, or the range is longer than 366 days.

## GET /v2/invoices/{invoiceId}/pdf

Downloads an invoice as a PDF file.

Required scope: invoices:read. Rate limit: 20 requests per minute per key. Available since version 2.1.

Parameters:

- invoiceId (path, string, required): the invoice number, for example INV-26-018840.

Errors:

- 404 INVOICE_NOT_FOUND: no invoice has this number.

The response has the content type application/pdf, not JSON.

## GET /v2/shipments/{shipmentId}

Returns where a shipment is, with the carrier and its tracking number.

Required scope: shipments:read. Rate limit: 120 requests per minute per key. Available since version 2.1.

Parameters:

- shipmentId (path, string, required): the shipment number shown on the dispatch note.

Errors:

- 404 SHIPMENT_NOT_FOUND: no shipment has this number.

Tracking events from the carrier can arrive up to four hours late.

## POST /v2/returns

Raises a return for products from a delivered order.

Required scope: returns:write. Rate limit: 10 requests per minute per key. Available since version 2.2.

Parameters:

- orderId (body, string, required): the order the products came from.
- lines (body, array, required): the codes and quantities to return.
- reason (body, string, required): one of damaged, wrong_item, not_needed or faulty.

Errors:

- 422 RETURN_WINDOW_CLOSED: more than 30 days have passed since delivery.
- 422 NOT_RETURNABLE: the line is cut, opened or custom-ordered.

A return worth more than Rs 50,000 is charged a 10 percent restocking fee, shown in the response.

## GET /v2/returns/{returnId}

Returns the status of a return and the credit note number once it is approved.

Required scope: returns:read. Rate limit: 60 requests per minute per key. Available since version 2.2.

Parameters:

- returnId (path, string, required): the return number, for example RET-2026-0091.

Errors:

- 404 RETURN_NOT_FOUND: no return has this number.

## POST /v2/webhooks

Registers a URL that receives events.

Required scope: webhooks:manage. Rate limit: 10 requests per minute per key. Available since version 2.1.

Parameters:

- url (body, string, required): an HTTPS URL that answers within 10 seconds.
- events (body, array, required): event names such as order.dispatched or stock.low.

Errors:

- 400 INSECURE_URL: the URL does not use HTTPS.
- 400 TOO_MANY_WEBHOOKS: the account already has 10 webhooks.

The response contains the signing secret. It is shown only once, so store it straight away.

## DELETE /v2/webhooks/{webhookId}

Removes a webhook. Events already queued for it are dropped.

Required scope: webhooks:manage. Rate limit: 10 requests per minute per key. Available since version 2.1.

Parameters:

- webhookId (path, string, required): the id returned when the webhook was registered.

Errors:

- 404 WEBHOOK_NOT_FOUND: no webhook has this id.

## GET /v2/customers/me

Returns the account that owns the API key, with its credit limit and current balance.

Required scope: account:read. Rate limit: 60 requests per minute per key. Available since version 2.0.

This endpoint takes no parameters.

Errors:

- 401 INVALID_KEY: the API key is missing, revoked or mistyped.
