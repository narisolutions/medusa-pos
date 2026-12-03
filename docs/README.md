# POS Documentation

This directory holds two kinds of document, kept apart on purpose:

- **Feature docs** (subdirectories) — **portable and product-agnostic**, written so the
  concepts and logic can be reused in a **different POS application**, for example a
  restaurant POS that does **not** use a Medusa backend.
- **Project docs** (files at this level) — the opposite: specific to *this* deployment,
  naming our branches, backends and open work. They date quickly, and that is fine.

## Feature docs

Each feature lives in its own subdirectory. Within a feature, docs are split into:

- **Concept docs** — the domain, rules, and flows, written independent of any
  particular backend or framework.
- **Portability notes** — what is generic vs. what is specific to this app's stack
  (Tauri + React + Medusa), and how to swap the specific parts out.

## Conventions

- Money is documented in **display units** (e.g. `50.00` = fifty in store currency),
  not minor units, unless a doc says otherwise.
- "Backend-specific" call-outs mark anything tied to Medusa; everything else is
  intended to be reusable.

## Features

| Feature | Status | Docs |
|---|---|---|
| [Cash Reconciliation](./cash-reconciliation/README.md) | released; X/Z reports and session book since v0.9.0 | Register open/close, expected-cash tracking, discrepancy reporting, non-fiscal X/Z |
| [Draft Orders & Parked Sales](./draft-orders/README.md) | phase 1 (released v0.6.0) | Park an in-progress sale and resume it later; stock re-check on resume, inventory holds spec'd for phase 2 |
| [Post-Sale](./post-sale/README.md) | built (released v0.7.0) | Returns, exchanges and additional charges from the order page, settled at the till |
| [Touch UI design system](./ui-ux/README.md) | in use (released v0.8.0) | Tokens, components and patterns every screen is built from; rules enforced by `yarn check:ui` |
| [Customer display](./customer-display/README.md) | v1, preview (released v0.10.0) | Buyer-facing second monitor showing the sale live: cart, payment, change, thank you |
| [Role Management](./role-management/README.md) | on hold — waits for Medusa's own roles; no custom system | Operator identity, staff roles, permissions and manager approval — replaces the register-scoped manager PIN |

> More feature subdirectories will be added here over time.

## Project docs

| Doc | What it covers |
|---|---|
| [pos-toolkit & QR hand-off status](./pos-toolkit-and-handoff-status.md) | What is still open on the pos-toolkit adoption and the Brindola transfer ticket: work blocked on other teams, open decisions, known defects, and verification gaps |
| [Known limitations](./known-limitations.md) | Gaps we know about and chose not to fix yet: what the operator sees, why, and what a fix would take |
