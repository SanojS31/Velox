/**
 * A made-up REST API reference. Its endpoint sections share one template, so they read alike and
 * differ mainly in paths, scopes, limits and error codes: hard for retrieval, easy to check.
 */

interface Param {
  name: string;
  in: "path" | "query" | "body";
  type: string;
  required: boolean;
  description: string;
}

interface Endpoint {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  scope: string;
  ratePerMinute: number;
  since: string;
  params: Param[];
  errors: [number, string, string][];
  notes?: string;
}

const ENDPOINTS: Endpoint[] = [
  {
    method: "GET",
    path: "/v2/products",
    summary: "Lists products in the catalogue, newest first.",
    scope: "catalogue:read",
    ratePerMinute: 300,
    since: "2.0",
    params: [
      {
        name: "category",
        in: "query",
        type: "string",
        required: false,
        description: "a category prefix such as HNG or VLV",
      },
      {
        name: "status",
        in: "query",
        type: "string",
        required: false,
        description: "active or discontinued; the default is active",
      },
      {
        name: "cursor",
        in: "query",
        type: "string",
        required: false,
        description: "the next_cursor value from the previous page",
      },
    ],
    errors: [
      [400, "INVALID_CATEGORY", "the category prefix is not one of the twelve known prefixes"],
    ],
  },
  {
    method: "GET",
    path: "/v2/products/{code}",
    summary:
      "Returns one product with its price, GST rate and replacement code if it is discontinued.",
    scope: "catalogue:read",
    ratePerMinute: 300,
    since: "2.0",
    params: [
      {
        name: "code",
        in: "path",
        type: "string",
        required: true,
        description: "the full product code, for example VLV-112",
      },
    ],
    errors: [[404, "PRODUCT_NOT_FOUND", "no product has this code"]],
  },
  {
    method: "GET",
    path: "/v2/stock/{code}",
    summary: "Returns live stock for one product in each warehouse.",
    scope: "stock:read",
    ratePerMinute: 120,
    since: "2.1",
    params: [
      {
        name: "code",
        in: "path",
        type: "string",
        required: true,
        description: "the full product code",
      },
      {
        name: "warehouse",
        in: "query",
        type: "string",
        required: false,
        description: "limit the result to one warehouse: Hosur, Coimbatore, Pune or Bhiwandi",
      },
    ],
    errors: [
      [404, "PRODUCT_NOT_FOUND", "no product has this code"],
      [400, "UNKNOWN_WAREHOUSE", "the warehouse name is not recognised"],
    ],
    notes:
      "Stock figures are cached for 60 seconds, so two calls a few seconds apart can return the same numbers.",
  },
  {
    method: "POST",
    path: "/v2/stock/reservations",
    summary: "Holds stock for a customer before an order is placed.",
    scope: "stock:write",
    ratePerMinute: 60,
    since: "2.3",
    params: [
      {
        name: "code",
        in: "body",
        type: "string",
        required: true,
        description: "the full product code",
      },
      {
        name: "quantity",
        in: "body",
        type: "integer",
        required: true,
        description: "units to hold, from 1 to 5000",
      },
      {
        name: "holdMinutes",
        in: "body",
        type: "integer",
        required: false,
        description: "how long to hold the stock, from 5 to 120 minutes; the default is 30",
      },
    ],
    errors: [
      [409, "INSUFFICIENT_STOCK", "fewer units are free than the quantity asked for"],
      [422, "PRODUCT_DISCONTINUED", "discontinued products cannot be reserved"],
    ],
    notes:
      "A reservation that is not turned into an order before it expires is released automatically.",
  },
  {
    method: "POST",
    path: "/v2/orders",
    summary: "Places an order. Reserved stock is used first, then free stock.",
    scope: "orders:write",
    ratePerMinute: 30,
    since: "2.0",
    params: [
      {
        name: "lines",
        in: "body",
        type: "array",
        required: true,
        description: "up to 200 lines, each with a code and a quantity",
      },
      {
        name: "reservationIds",
        in: "body",
        type: "array",
        required: false,
        description: "reservations to use for this order",
      },
      {
        name: "poNumber",
        in: "body",
        type: "string",
        required: false,
        description: "the customer's own purchase order number, up to 40 characters",
      },
    ],
    errors: [
      [409, "INSUFFICIENT_STOCK", "a line asks for more units than are free"],
      [422, "CREDIT_LIMIT_EXCEEDED", "the order would take the account over its credit limit"],
      [400, "TOO_MANY_LINES", "the order has more than 200 lines"],
    ],
    notes:
      "Send an Idempotency-Key header so that a retried request cannot create the same order twice.",
  },
  {
    method: "GET",
    path: "/v2/orders/{orderId}",
    summary: "Returns one order with its lines and current status.",
    scope: "orders:read",
    ratePerMinute: 120,
    since: "2.0",
    params: [
      {
        name: "orderId",
        in: "path",
        type: "string",
        required: true,
        description: "the order number, for example ORD-2026-00412",
      },
    ],
    errors: [[404, "ORDER_NOT_FOUND", "no order has this number"]],
  },
  {
    method: "PATCH",
    path: "/v2/orders/{orderId}",
    summary:
      "Changes the quantities or purchase order number of an order that has not been picked yet.",
    scope: "orders:write",
    ratePerMinute: 30,
    since: "2.2",
    params: [
      {
        name: "orderId",
        in: "path",
        type: "string",
        required: true,
        description: "the order number",
      },
      {
        name: "lines",
        in: "body",
        type: "array",
        required: false,
        description: "the new quantities; a quantity of 0 removes the line",
      },
      {
        name: "poNumber",
        in: "body",
        type: "string",
        required: false,
        description: "a new purchase order number",
      },
    ],
    errors: [
      [
        409,
        "ORDER_ALREADY_PICKED",
        "the warehouse has started picking the order, so it can no longer change",
      ],
      [404, "ORDER_NOT_FOUND", "no order has this number"],
    ],
  },
  {
    method: "DELETE",
    path: "/v2/orders/{orderId}",
    summary: "Cancels an order that has not been dispatched.",
    scope: "orders:write",
    ratePerMinute: 30,
    since: "2.0",
    params: [
      {
        name: "orderId",
        in: "path",
        type: "string",
        required: true,
        description: "the order number",
      },
    ],
    errors: [
      [409, "ORDER_ALREADY_DISPATCHED", "the order has left the warehouse; raise a return instead"],
    ],
    notes: "A cancelled order keeps its number and shows the status cancelled.",
  },
  {
    method: "GET",
    path: "/v2/invoices",
    summary: "Lists invoices for the account, newest first.",
    scope: "invoices:read",
    ratePerMinute: 60,
    since: "2.0",
    params: [
      {
        name: "from",
        in: "query",
        type: "date",
        required: false,
        description: "the earliest invoice date, as YYYY-MM-DD",
      },
      {
        name: "to",
        in: "query",
        type: "date",
        required: false,
        description: "the latest invoice date, as YYYY-MM-DD",
      },
      {
        name: "unpaid",
        in: "query",
        type: "boolean",
        required: false,
        description: "true to list only unpaid invoices",
      },
    ],
    errors: [
      [400, "INVALID_DATE_RANGE", "from is later than to, or the range is longer than 366 days"],
    ],
  },
  {
    method: "GET",
    path: "/v2/invoices/{invoiceId}/pdf",
    summary: "Downloads an invoice as a PDF file.",
    scope: "invoices:read",
    ratePerMinute: 20,
    since: "2.1",
    params: [
      {
        name: "invoiceId",
        in: "path",
        type: "string",
        required: true,
        description: "the invoice number, for example INV-26-018840",
      },
    ],
    errors: [[404, "INVOICE_NOT_FOUND", "no invoice has this number"]],
    notes: "The response has the content type application/pdf, not JSON.",
  },
  {
    method: "GET",
    path: "/v2/shipments/{shipmentId}",
    summary: "Returns where a shipment is, with the carrier and its tracking number.",
    scope: "shipments:read",
    ratePerMinute: 120,
    since: "2.1",
    params: [
      {
        name: "shipmentId",
        in: "path",
        type: "string",
        required: true,
        description: "the shipment number shown on the dispatch note",
      },
    ],
    errors: [[404, "SHIPMENT_NOT_FOUND", "no shipment has this number"]],
    notes: "Tracking events from the carrier can arrive up to four hours late.",
  },
  {
    method: "POST",
    path: "/v2/returns",
    summary: "Raises a return for products from a delivered order.",
    scope: "returns:write",
    ratePerMinute: 10,
    since: "2.2",
    params: [
      {
        name: "orderId",
        in: "body",
        type: "string",
        required: true,
        description: "the order the products came from",
      },
      {
        name: "lines",
        in: "body",
        type: "array",
        required: true,
        description: "the codes and quantities to return",
      },
      {
        name: "reason",
        in: "body",
        type: "string",
        required: true,
        description: "one of damaged, wrong_item, not_needed or faulty",
      },
    ],
    errors: [
      [422, "RETURN_WINDOW_CLOSED", "more than 30 days have passed since delivery"],
      [422, "NOT_RETURNABLE", "the line is cut, opened or custom-ordered"],
    ],
    notes:
      "A return worth more than Rs 50,000 is charged a 10 percent restocking fee, shown in the response.",
  },
  {
    method: "GET",
    path: "/v2/returns/{returnId}",
    summary: "Returns the status of a return and the credit note number once it is approved.",
    scope: "returns:read",
    ratePerMinute: 60,
    since: "2.2",
    params: [
      {
        name: "returnId",
        in: "path",
        type: "string",
        required: true,
        description: "the return number, for example RET-2026-0091",
      },
    ],
    errors: [[404, "RETURN_NOT_FOUND", "no return has this number"]],
  },
  {
    method: "POST",
    path: "/v2/webhooks",
    summary: "Registers a URL that receives events.",
    scope: "webhooks:manage",
    ratePerMinute: 10,
    since: "2.1",
    params: [
      {
        name: "url",
        in: "body",
        type: "string",
        required: true,
        description: "an HTTPS URL that answers within 10 seconds",
      },
      {
        name: "events",
        in: "body",
        type: "array",
        required: true,
        description: "event names such as order.dispatched or stock.low",
      },
    ],
    errors: [
      [400, "INSECURE_URL", "the URL does not use HTTPS"],
      [400, "TOO_MANY_WEBHOOKS", "the account already has 10 webhooks"],
    ],
    notes:
      "The response contains the signing secret. It is shown only once, so store it straight away.",
  },
  {
    method: "DELETE",
    path: "/v2/webhooks/{webhookId}",
    summary: "Removes a webhook. Events already queued for it are dropped.",
    scope: "webhooks:manage",
    ratePerMinute: 10,
    since: "2.1",
    params: [
      {
        name: "webhookId",
        in: "path",
        type: "string",
        required: true,
        description: "the id returned when the webhook was registered",
      },
    ],
    errors: [[404, "WEBHOOK_NOT_FOUND", "no webhook has this id"]],
  },
  {
    method: "GET",
    path: "/v2/customers/me",
    summary:
      "Returns the account that owns the API key, with its credit limit and current balance.",
    scope: "account:read",
    ratePerMinute: 60,
    since: "2.0",
    params: [],
    errors: [[401, "INVALID_KEY", "the API key is missing, revoked or mistyped"]],
  },
];

function paramLine(p: Param): string {
  return `- ${p.name} (${p.in}, ${p.type}, ${p.required ? "required" : "optional"}): ${p.description}.`;
}

function endpointSection(e: Endpoint): string {
  const parts = [
    `## ${e.method} ${e.path}`,
    e.summary,
    `Required scope: ${e.scope}. Rate limit: ${e.ratePerMinute} requests per minute per key. Available since version ${e.since}.`,
  ];
  if (e.params.length) parts.push(`Parameters:\n\n${e.params.map(paramLine).join("\n")}`);
  else parts.push("This endpoint takes no parameters.");
  parts.push(
    `Errors:\n\n${e.errors.map(([status, code, meaning]) => `- ${status} ${code}: ${meaning}.`).join("\n")}`,
  );
  if (e.notes) parts.push(e.notes);
  return parts.join("\n\n");
}

const GENERAL = `# Kaveri Partner API v2 Reference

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

A sandbox at https://sandbox.kaveritools.example accepts the same requests with sandbox keys. Orders placed there are never dispatched, and the sandbox is reset every Sunday at 02:00 IST.`;

export function buildApiReference(): string {
  return `${[GENERAL, ...ENDPOINTS.map(endpointSection)].join("\n\n")}\n`;
}
